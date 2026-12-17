import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { internshipTestMongoUri } from "./config";
import { connectInternDatabase, createInternshipDomain, type Principal } from "./domain";

/**
 * Team resource sharing on a real replica set: one transaction per request, replay protection,
 * concurrent edits, and what staff and interns then read back. GitHub isn't configured here,
 * so nothing is ever sent to it.
 */
const uri = internshipTestMongoUri();
if (!uri) throw new Error("Set INTERNSHIP_TEST_MONGODB_URI for the isolated integration test.");
const prefix = `test_team_res_${randomUUID().replaceAll("-", "")}_`;
let connection: Awaited<ReturnType<typeof connectInternDatabase>>;
let domain: ReturnType<typeof createInternshipDomain>;
let admin: Principal;
let sequence = 0;
const requestKey = () => `test-team-resources-${String(++sequence).padStart(10, "0")}`;
const call = (method: string, params: Record<string, any>, actor: Principal | null = admin, key = requestKey()) => domain.execute(method, params, actor, key) as Promise<any>;
const id = (n: number) => `TR-${String(n).padStart(3, "0")}`;
const intern = (applicationId: string): Principal => ({ id: `acct-${applicationId}`, role: "intern", name: applicationId, email: `${applicationId.toLowerCase()}@example.test`, applicationId, sessionVersion: 1 } as Principal);
const orion = Array.from({ length: 50 }, (_, i) => id(i + 1)), lyra = [id(101), id(102)];
const project = () => domain.collection("projects").findOne({ _id: "TR-P1" }) as Promise<any>;
const labels = async (applicationId: string) => {
  const snapshot = await call("intern.snapshot", {}, intern(applicationId));
  const mine = (snapshot.my?.projects ?? snapshot.projects ?? []).find((row: any) => row.id === "TR-P1");
  return (mine?.links ?? []).map((link: any) => link.label).sort();
};

beforeAll(async () => {
  connection = await connectInternDatabase(uri!);
  domain = createInternshipDomain({ ...connection, prefix });
  await domain.initialize();
  await domain.collection("accounts").insertOne({ _id: "tr-admin", role: "company", staffRole: "admin", name: "Asha Admin", email: "tr-admin@example.test", sessionVersion: 1 });
  admin = (await domain.account("tr-admin"))!;
  const everyone = [...orion, ...lyra];
  await domain.collection("applications").insertMany(everyone.map(_id => ({ _id, name: `Intern ${_id}`, email: `${_id.toLowerCase()}@example.test`, programId: "software-engineer", program: "Software Engineer Intern", status: "Joined", batch: "Batch 1" })));
  await domain.collection("interns").insertMany(everyone.map(applicationId => ({ _id: `INT-${applicationId}`, applicationId, batch: "Batch 1", status: "Active", projectIds: [], revision: 1 })));
  await domain.collection("projects").insertOne({ _id: "TR-P1", name: "Customer platform", description: "", status: "In progress", programId: "software-engineer", team: [], links: [{ id: "LNK-all", kind: "docs", label: "Handbook", url: "https://docs.example.test/handbook", visibleToInterns: true, access: {}, createdOn: "2026-12-01" }], createdOn: "2026-12-01" });
  for (const [_id, name, members] of [["TR-T1", "Orion", orion], ["TR-T2", "Lyra", lyra]] as const) {
    await domain.collection("teams").insertOne({ _id, name, nameKey: name.toLowerCase(), batch: "Batch 1", status: "Active", members: [...members], projectIds: [], revision: 1 });
    await domain.collection("team_memberships").insertMany(members.map(member => ({ _id: member, teamId: _id })));
    await call("team.assignProject", { id: _id, projectId: "TR-P1" });
  }
}, 60_000);
afterAll(async () => {
  if (!connection) return;
  for (const { name } of await connection.db.listCollections({}, { nameOnly: true }).toArray()) if (name.startsWith(prefix)) await connection.db.collection(name).drop();
  await connection.client.close();
}, 60_000);

const share = (params: any, key?: string) => call("project.link.shareTeam", { projectId: "TR-P1", teamId: "TR-T1", ...params }, admin, key);
const notices = (applicationId: string) => domain.collection("notifications").countDocuments({ applicationId, title: "New project resources" });

test("one request shares with all 50 members, and replaying it changes nothing", async () => {
  const links = [
    { kind: "repository", label: "API", url: "https://github.com/olentra/api", role: "push" },
    { kind: "docs", label: "Guide", url: "https://docs.example.test/guide" },
  ];
  const key = requestKey(), result = await share({ links }, key);
  expect(result).toMatchObject({ created: 2, recipientCount: 50, connectedCount: 0 });
  expect(await share({ links }, key)).toEqual(result);
  expect(await share({ links })).toMatchObject({ created: 0, alreadyShared: 2 });
  expect((await project()).links).toHaveLength(3);
  expect(await notices(orion[49]!)).toBe(1);
  expect(await notices(lyra[0]!)).toBe(0);
  expect(await labels(orion[49]!)).toEqual(["API", "Guide", "Handbook"]);
  expect(await labels(lyra[0]!)).toEqual(["Handbook"]);
}, 60_000);

test("staff lists carry the resolved audience; the stored project never does", async () => {
  const listed = (await call("project.list", { id: "TR-P1", page: 1, pageSize: 1 })).items[0];
  expect(listed.resourceTeams.find((team: any) => team.id === "TR-T1")).toMatchObject({ name: "Orion", status: "Active", canShare: true });
  expect(listed.links.find((link: any) => link.label === "API").resolvedMemberIds).toHaveLength(50);
  expect((await project()).links.some((link: any) => "resolvedMemberIds" in link)).toBe(false);
});

test("a rejected batch is rolled back, and an older client cannot drop a team audience", async () => {
  const before = await project(), team = await domain.collection("teams").findOne({ _id: "TR-T1" });
  await expect(share({ links: [{ kind: "docs", label: "Fine", url: "https://docs.example.test/fine" }, { kind: "docs", label: "Bad", url: "ftp://nope" }] })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  const api = before.links.find((link: any) => link.label === "API");
  const { teamIds: _t, audienceVersion: _v, ...old } = api;
  await expect(call("project.link.save", { projectId: "TR-P1", link: { ...old, role: "pull" } })).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(call("project.link.save", { projectId: "TR-P1", link: { ...api, audienceVersion: api.audienceVersion - 1 } })).rejects.toMatchObject({ code: "CONFLICT" });
  expect((await project()).links).toEqual(before.links);
  expect((await domain.collection("teams").findOne({ _id: "TR-T1" }))!.revision).toBe(team!.revision);
  // A current client changes the role and keeps the audience.
  await call("project.link.save", { projectId: "TR-P1", link: { ...api, role: "pull" } });
  expect((await project()).links.find((link: any) => link.id === api.id)).toMatchObject({ role: "pull", teamIds: ["TR-T1"], members: [] });
});

test("teams sharing at the same moment both win, and one repository stays one record", async () => {
  await Promise.all([
    share({ links: [{ kind: "design", label: "Orion board", url: "https://figma.com/file/orion" }] }),
    share({ teamId: "TR-T2", links: [{ kind: "repository", label: "API again", url: "https://github.com/Olentra/API.git" }, { kind: "design", label: "Lyra board", url: "https://figma.com/file/lyra" }] }),
  ]);
  const links = (await project()).links;
  expect(links.filter((link: any) => link.kind === "repository")).toHaveLength(1);
  expect([...links.find((link: any) => link.label === "API").teamIds].sort()).toEqual(["TR-T1", "TR-T2"]);
  expect(await labels(lyra[0]!)).toEqual(["API", "Handbook", "Lyra board"]);
  expect(await labels(orion[0]!)).toEqual(["API", "Guide", "Handbook", "Orion board"]);
}, 30_000);

test("access moves with the member, and pauses while the team is archived", async () => {
  await call("team.moveMember", { id: "TR-T1", toId: "TR-T2", applicationId: orion[0] });
  expect(await labels(orion[0]!)).toEqual(["API", "Handbook", "Lyra board"]);
  await call("team.archive", { id: "TR-T1" });
  expect(await labels(orion[1]!)).toEqual(["Handbook"]);
  await call("team.restore", { id: "TR-T1" });
  expect(await labels(orion[1]!)).toEqual(["API", "Guide", "Handbook", "Orion board"]);
}, 30_000);

test("stopping a share for 50 people records each GitHub removal in the same transaction", async () => {
  const link = (await project()).links.find((row: any) => row.label === "API"), members = orion.slice(1);
  await domain.collection("github_grants").insertMany(members.map(applicationId => ({ _id: `olentra/api#${applicationId}`, owner: "olentra", repo: "api", applicationId, status: "granted" })));
  const result = await call("project.link.unshareTeam", { projectId: "TR-P1", teamId: "TR-T1", linkIds: [link.id], expectedVersions: { [link.id]: link.audienceVersion } });
  expect(result).toMatchObject({ unshared: 1 });
  expect(await domain.collection("github_grants").countDocuments({ "teamRevocation.linkId": link.id })).toBe(49);
  expect(await labels(orion[1]!)).toEqual(["Guide", "Handbook", "Orion board"]);
  expect(await labels(lyra[0]!)).toContain("API");
  const audited = await domain.collection("staff_audit").find({ action: "project.link.unshareTeam" }).toArray();
  expect(audited).toHaveLength(1);
}, 30_000);
