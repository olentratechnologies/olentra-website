import { expect, test } from "bun:test";
import { affectsInsights, createPublicInsights, publicApplicantName, throttle } from "../../src/modules/insights/insights.service";

const BOTH = [{ _id: "software-engineer", name: "Software Engineer Intern", enabled: true, fee: 0, stipend: 15000 }];

function stubCollections({ facets, recent, projects = 0, certificates = 0, programs = BOTH, compensationMode = "both" }: { facets: any; recent: any[]; projects?: number; certificates?: number | { _id: string; count: number }[]; programs?: any[]; compensationMode?: string }) {
  const certificateRows = Array.isArray(certificates) ? certificates : certificates ? [{ _id: "software-engineer", count: certificates }] : [];
  const calls: Record<string, number> = {}, pipelines: Record<string, any[]> = {}, counts: Record<string, any> = {};
  const make = (name: string) => ({
    collectionName: `test_${name}`,
    find: () => ({ sort: () => ({ toArray: async () => programs }) }),
    findOne: async () => ({ _id: "program", compensationMode }),
    aggregate: (pipeline: any[]) => { calls[name] = (calls[name] || 0) + 1; pipelines[name] = pipeline; return { toArray: async () => (name === "applications" ? [facets] : name === "certificates" ? certificateRows : recent) }; },
    countDocuments: async (filter: any) => { counts[name] = filter; return name === "projects" ? projects : certificates; },
  });
  return { collection: (name: string) => make(name) as any, calls, pipelines, counts };
}

const month = new Date().toISOString().slice(0, 7);
const facets = {
  statuses: [
    { _id: "Applied", count: 10 }, { _id: "Under Review", count: 4 }, { _id: "Shortlisted", count: 3 },
    { _id: "Selected", count: 2 }, { _id: "Joined", count: 5 }, { _id: "Rejected", count: 6 },
  ],
  programs: [{ _id: "software-engineer", count: 30 }],
  monthly: [{ _id: { month, program: "software-engineer" }, count: 9 }],
  skills: [{ name: "React", count: 6 }, { name: "Python", count: 3 }],
};
const recent = [
  { createdAt: new Date("2026-11-12T10:15:42.123Z"), programId: "software-engineer", name: "Priya Sharma", email: "priya@example.test" },
  { createdAt: new Date("2026-11-12T09:00:00Z") },
];

test("public insights compute the selection funnel and monthly totals", async () => {
  const { collection } = stubCollections({ facets, recent, projects: 4, certificates: 3 });
  const value = await createPublicInsights({ collection }).calculate();
  expect(value.programs).toEqual([{ id: "software-engineer", name: "Software Engineer Intern", accent: "#2583ff" }]);
  expect(value.totals).toEqual({ applied: 30, reviewed: 14, shortlisted: 10, selected: 7, onboarded: 5, certified: 3, projects: 4 });
  expect(value.byProgram).toEqual({ "software-engineer": 30 });
  expect(value).not.toHaveProperty("byRole");
  expect(value.thisMonth).toBe(9);
  expect(value.months).toHaveLength(12);
  expect(value.months[11]["software-engineer"]).toBe(9);
  expect(value.months[11].applications).toBe(9);
  expect(value.topSkills).toEqual([{ name: "React", count: 6 }, { name: "Python", count: 3 }]);
});

test("public insights do not split applicants by intern role", async () => {
  const { collection, pipelines } = stubCollections({ facets, recent });
  const value = await createPublicInsights({ collection }).calculate();
  expect(value).not.toHaveProperty("byRole");
  expect(JSON.stringify(pipelines.applications)).not.toContain("$roleId");
});

test("public insights shorten applicant names and round activity to the minute", async () => {
  const { collection } = stubCollections({ facets, recent });
  const value = await createPublicInsights({ collection }).calculate();
  expect(value.recent).toEqual([{ programId: "software-engineer", at: "2026-11-12T10:15:00.000Z", name: "Priya S." }]);
  const json = JSON.stringify(value);
  expect(json).not.toContain("@");
  expect(json).not.toContain("Sharma");
});

test("public applicant names keep a first name and last initial only", () => {
  expect(publicApplicantName("Priya Sharma")).toBe("Priya S.");
  expect(publicApplicantName("  aarav ")).toBe("Aarav");
  expect(publicApplicantName("bethi manideep kumar")).toBe("Bethi K.");
  expect(publicApplicantName("")).toBe("");
  expect(publicApplicantName(undefined)).toBe("");
  expect(publicApplicantName("A".repeat(80)).length).toBe(32);
});

test("public insights cover only the enabled internship program in program settings", async () => {
  const programs = [{ ...BOTH[0], enabled: false }];
  const { collection } = stubCollections({ facets, recent: [...recent, { createdAt: new Date(), programId: "software-engineer" }], programs });
  const value = await createPublicInsights({ collection }).calculate();
  expect(value.programs).toEqual([]);
  expect(value.byProgram).toEqual({});
  expect(value.recent).toEqual([]);
  expect(value.thisMonth).toBe(0);
});

test("compensation mode in Settings filters the program exactly like the dashboard", async () => {
  const free = await createPublicInsights({ collection: stubCollections({ facets, recent, compensationMode: "free" }).collection }).calculate();
  expect(free.programs.map(track => track.id)).toEqual([]);
  expect(free.byProgram).toEqual({});
  const paid = await createPublicInsights({ collection: stubCollections({ facets, recent, compensationMode: "paid" }).collection }).calculate();
  expect(paid.programs.map(track => track.id)).toEqual(["software-engineer"]);
  expect(paid.byProgram).toEqual({ "software-engineer": 30 });
  const both = await createPublicInsights({ collection: stubCollections({ facets, recent, compensationMode: "both" }).collection }).calculate();
  expect(both.programs.map(track => track.id)).toEqual(["software-engineer"]);
  expect(both.byProgram).toEqual({ "software-engineer": 30 });
  const unconfigured = await createPublicInsights({ collection: stubCollections({ facets, recent, programs: [{ ...BOTH[0], fee: null }] }).collection }).calculate();
  expect(unconfigured.programs.map(track => track.id)).toEqual([]);
});

test("public insights are empty when every track is disabled", async () => {
  const { collection, calls } = stubCollections({ facets, recent, programs: BOTH.map(row => ({ ...row, enabled: false })) });
  const value = await createPublicInsights({ collection }).calculate();
  expect(value.programs).toEqual([]);
  expect(value.totals.applied).toBe(0);
  expect(value.recent).toEqual([]);
  expect(value).not.toHaveProperty("byRole");
  expect(calls.applications).toBeUndefined();
});

test("public insights share one aggregation until invalidated", async () => {
  const { collection, calls } = stubCollections({ facets, recent });
  const insights = createPublicInsights({ collection });
  await Promise.all([insights.get(), insights.get()]);
  await insights.get();
  expect(calls.applications).toBe(1);
  insights.invalidate();
  await insights.get();
  expect(calls.applications).toBe(2);
});

test("only internship lifecycle events move public insights", () => {
  for (const type of ["program.configure", "application.created", "application.updated", "onboarding.approve", "offer.accept", "certificate.generate", "project.create", "intern.update"]) expect(affectsInsights(type)).toBe(true);
  for (const type of ["changed", "staff.changed", undefined]) expect(affectsInsights(type)).toBe(false);
});

test("throttle coalesces a burst into a leading and a trailing call", async () => {
  let count = 0;
  const run = throttle(() => { count++; }, 40);
  for (let i = 0; i < 10; i++) run();
  await new Promise(resolve => setTimeout(resolve, 5));
  expect(count).toBe(1);
  for (let i = 0; i < 10; i++) run();
  await new Promise(resolve => setTimeout(resolve, 80));
  expect(count).toBe(2);
  run.cancel();
});

test("each role gets its colour, careers page order and its own numbers; stages wait for enough applications", async () => {
  const programs = [
    { _id: "seo", name: "SEO Intern", enabled: true, fee: 0, stipend: 0, order: 3, accent: "#D97706" },
    { _id: "software-engineer", name: "Software Engineer Intern", enabled: true, fee: 0, stipend: 0, order: 0, accent: "red;" },
    { _id: "draft-role", name: "Draft", enabled: true, fee: 0, stipend: 0, order: 1, status: "draft" },
  ];
  const roleFacets = {
    ...facets,
    statuses: [{ _id: "Applied", count: 14 }, { _id: "Shortlisted", count: 4 }, { _id: "Joined", count: 3 }],
    roleStatuses: [
      { _id: { program: "software-engineer", status: "Applied" }, count: 9 }, { _id: { program: "software-engineer", status: "Shortlisted" }, count: 4 },
      { _id: { program: "software-engineer", status: "Joined" }, count: 3 }, { _id: { program: "seo", status: "Applied" }, count: 5 },
      { _id: { program: "draft-role", status: "Applied" }, count: 7 },
    ],
    monthly: [{ _id: { month, program: "seo" }, count: 2 }, { _id: { month, program: "software-engineer" }, count: 6 }],
  };
  const value = await createPublicInsights({ collection: stubCollections({ facets: roleFacets, recent, programs, compensationMode: "free", certificates: [{ _id: "software-engineer", count: 2 }, { _id: "draft-role", count: 9 }] }).collection }).calculate();
  expect(value.programs).toEqual([
    { id: "software-engineer", name: "Software Engineer Intern", accent: "#2583ff" },
    { id: "seo", name: "SEO Intern", accent: "#d97706" },
  ]);
  expect(value.roleStats["software-engineer"]).toEqual({ applied: 16, thisMonth: 6, lastMonth: 0, stages: { reviewed: 7, shortlisted: 7, selected: 3, onboarded: 3, certified: 2 } });
  // Fewer than 10 applications: the count is public, the stages are not.
  expect(value.roleStats.seo).toEqual({ applied: 5, thisMonth: 2, lastMonth: 0, stages: null });
  expect(value.roleStats).not.toHaveProperty("draft-role");
  expect(value.totals.certified).toBe(2);
  expect(value).not.toHaveProperty("byRole");
});
