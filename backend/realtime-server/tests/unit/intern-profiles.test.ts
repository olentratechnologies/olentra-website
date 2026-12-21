import { expect, test } from "bun:test";
import { createInternshipQueries, INTERN_PROFILE_FIELDS } from "../../src/modules/queries/query.service";
import { createStaffManagement, STAFF_PERMISSIONS } from "../../src/modules/staff/staff.service";
import type { Principal } from "../../src/shared/principal";

/**
 * "View intern profiles" lets staff who form teams see each joined intern's skills, bio and work
 * links in the Interns list, without the applicant records (phone, location, résumé, notes, offer).
 */
const staff = (permissions: string[], extra: Partial<Principal> = {}): Principal => ({ id: "S1", role: "company", staffRole: "ROLE-teams", name: "Tess", email: "t@example.test", applicationId: null, sessionVersion: 1, permissions, ...extra });

function recorder() {
  const sent: { name: string; kind: string; query: any }[] = [];
  const cursor = () => { const api: any = { sort: () => api, skip: () => api, limit: () => api, project: () => api, toArray: async () => [] }; return api; };
  const collection = (name: string): any => ({
    collectionName: name,
    find: (filter: any) => { sent.push({ name, kind: "find", query: filter }); return cursor(); },
    findOne: async () => null,
    countDocuments: async () => 0,
    aggregate: (pipeline: any[]) => { sent.push({ name, kind: "aggregate", query: pipeline }); return { toArray: async () => [] }; },
  });
  return { sent, collection };
}

const applicationLookup = (pipeline: any[]) => pipeline.find((stage: any) => stage.$lookup?.as === "application").$lookup.pipeline[0].$project;
const searchStage = (pipeline: any[]) => JSON.stringify(pipeline.filter((stage: any) => stage.$match && JSON.stringify(stage.$match).includes("$regex")));

test("the permission is offered and needs basic intern information", () => {
  expect(STAFF_PERMISSIONS.map(permission => permission.id)).toContain("interns.profiles");
  expect(Object.keys(INTERN_PROFILE_FIELDS).sort()).toEqual(["bio", "github", "linkedin", "resumeSummary", "skills"]);
  for (const hidden of ["phone", "location", "resumeAttachmentId", "offer", "notes", "address"]) expect(INTERN_PROFILE_FIELDS).not.toHaveProperty(hidden);
});

test("intern rows carry skills and work links only for staff with the permission, and skills are searchable", async () => {
  const { sent, collection } = recorder();
  const queries = createInternshipQueries(collection);
  await queries.execute("intern.list", { search: "react" }, staff(["interns.read", "interns.profiles"]));
  const withProfiles = sent.find(row => row.name === "interns" && row.kind === "aggregate")!.query;
  expect(applicationLookup(withProfiles)).toMatchObject({ name: 1, skills: 1, bio: 1, github: 1, linkedin: 1 });
  expect(applicationLookup(withProfiles)).not.toHaveProperty("phone");
  expect(searchStage(withProfiles)).toContain("application.skills");

  sent.length = 0;
  await queries.execute("intern.list", { search: "react" }, staff(["interns.read"]));
  const basic = sent.find(row => row.name === "interns" && row.kind === "aggregate")!.query;
  expect(applicationLookup(basic)).not.toHaveProperty("skills");
  expect(applicationLookup(basic)).not.toHaveProperty("github");
  expect(searchStage(basic)).not.toContain("application.skills");
});

test("a role can't have intern profiles without basic intern information", async () => {
  const roles: any[] = [];
  const collection = (name: string): any => ({
    findOne: async () => null,
    find: () => ({ sort: () => ({ toArray: async () => roles }) }),
    insertOne: async (row: any) => { if (name === "staff_roles") roles.push(row); },
    countDocuments: async () => 0,
  });
  const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "a@example.test", applicationId: null, sessionVersion: 1 };
  const management = createStaffManagement({ collection, transact: async (_key: string, _actor: any, _input: any, fn: any) => fn({}) } as any);
  await expect(management.execute("role.create", { name: "Teams", permissions: ["interns.profiles"] }, admin, "k1")).rejects.toMatchObject({ code: "INVALID_REQUEST" });
});
