import { expect, test } from "bun:test";
import { AssessmentConfigError, DEFAULT_DELIVERABLES, handInSentence, normalizeAssessmentConfig } from "../../src/modules/assessments/assessment-config.mjs";
import { handedInItems, validateDeliverables } from "../../src/modules/assessments/assessments";
import { createInternshipDomain, type Principal } from "./domain";
import { createMemoryDb } from "./memory-mongo";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
const intern = (applicationId: string): Principal => ({ id: `U-${applicationId}`, role: "intern", name: applicationId, email: `${applicationId}@x.test`, applicationId, sessionVersion: 1 } as any);
let seq = 0;
const key = () => `role-assessment-${String(++seq).padStart(6, "0")}`;
const salesConfig = {
  title: "Day-1: Pitch a product",
  brief: "## Your task\nRecord a 3-minute sales pitch.",
  deliverables: [
    { label: "Pitch video", type: "video", required: true },
    { label: "Slide deck", type: "link", required: true, hint: "Google Slides or PDF link" },
    { label: "Why this product?", type: "text", required: false },
  ],
  criteria: [{ label: "Persuasion" }, { label: "Product understanding" }, { label: "Clarity" }],
  checklist: ["Pitch under 3 minutes", "Deck shared with view access"],
};

test("assignment setups are cleaned and checked; ids come from labels", () => {
  const config = normalizeAssessmentConfig(salesConfig);
  expect(config.deliverables.map((item: any) => [item.id, item.type, item.required])).toEqual([["pitchVideo", "video", true], ["slideDeck", "link", true], ["whyThisProduct", "text", false]]);
  expect(config.criteria.map((item: any) => item.id)).toEqual(["persuasion", "productUnderstanding", "clarity"]);
  expect(normalizeAssessmentConfig({}).deliverables).toEqual(DEFAULT_DELIVERABLES.map(item => ({ ...item })));
  expect(() => normalizeAssessmentConfig({ deliverables: [] })).toThrow(AssessmentConfigError);
  expect(() => normalizeAssessmentConfig({ deliverables: [{ label: "x", type: "carrier pigeon" }] })).toThrow("what kind");
  expect(() => normalizeAssessmentConfig({ deliverables: [{ label: "x", type: "text", required: false }] })).toThrow("at least one");
  expect(() => normalizeAssessmentConfig({ criteria: [] })).toThrow("1 to 10");
  // A label called "notes" can't clash with the free notes field.
  expect(normalizeAssessmentConfig({ deliverables: [{ label: "Notes", type: "text" }] }).deliverables[0].id).toBe("notes2");
});

test("emails name the hand-in items; the original assignment keeps its wording", () => {
  expect(handInSentence()).toBe("a video walkthrough, your live website and your public GitHub repository");
  expect(handInSentence(normalizeAssessmentConfig(salesConfig).deliverables)).toBe("your pitch video and your slide deck");
  expect(handInSentence([{ id: "crm", label: "CRM export", type: "link", required: true, hint: "" }])).toBe("your CRM export");
});

test("hand-ins are checked against what the assignment asked for", () => {
  const { deliverables } = normalizeAssessmentConfig(salesConfig);
  expect(() => validateDeliverables({ slideDeck: "https://docs.google.com/x" }, deliverables)).toThrow("pitch video");
  expect(() => validateDeliverables({ pitchVideo: "https://youtu.be/x", slideDeck: "http://insecure.test" }, deliverables)).toThrow("https");
  const ok = validateDeliverables({ pitchVideo: "https://youtu.be/x", slideDeck: "https://docs.google.com/presentation/d/1", whyThisProduct: "  Because it sells.  ", repoUrl: "ignored" }, deliverables);
  expect(ok as any).toEqual({ pitchVideo: "https://youtu.be/x", slideDeck: "https://docs.google.com/presentation/d/1", whyThisProduct: "Because it sells.", notes: "" });
  expect(handedInItems({ deliverables, submission: ok })).toEqual([{ label: "Pitch video", value: "https://youtu.be/x" }, { label: "Slide deck", value: "https://docs.google.com/presentation/d/1" }, { label: "Why this product?", value: "Because it sells." }]);
  // Older assignments (no saved setup) keep the original three links and short names.
  expect(handedInItems({ submission: { videoUrl: "https://a.test/v", liveUrl: "https://a.test", repoUrl: "https://github.com/a/b" } }).map(item => item.label)).toEqual(["Video", "Live website", "GitHub repository"]);
});

test("each intern gets their role's assignment; it is handed in and scored on its own items", async () => {
  const store = createMemoryDb();
  store.seed("test_programs", [{ _id: "software-engineer", name: "Software Engineer Intern", status: "published" }, { _id: "sales-intern", name: "Sales Intern", status: "published" }]);
  const app = (id: string, programId: string) => ({ _id: id, name: `${id} Person`, email: `${id}@x.test`, status: "Selected", schedule: "full_time", programId, program: programId, version: 1 });
  store.seed("test_applications", [app("eng", "software-engineer"), app("sales", "sales-intern")]);
  store.seed("test_offers", ["eng", "sales"].map(id => ({ _id: `O-${id}`, applicationId: id, status: "Accepted", startOn: "2026-12-14" })));
  store.seed("test_accounts", [{ _id: "admin", role: "company", staffRole: "admin", sessionVersion: 1, email: "admin@example.test", name: "Admin" }]);
  const sent: any[] = [];
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null });
  domain.setHooks({ sendApplicantStatus: async (notice: any) => { sent.push(notice); } });

  // A role without its own brief inherits the default; saving one makes it its own.
  expect(await domain.execute("assessment.brief.get", { programId: "sales-intern" }, admin, "")).toMatchObject({ inherited: true, programId: null });
  await expect(domain.execute("assessment.brief.save", { programId: "ghost-role", ...salesConfig }, admin, key())).rejects.toMatchObject({ code: "NOT_FOUND" });
  const saved = await domain.execute("assessment.brief.save", { programId: "sales-intern", ...salesConfig }, admin, key());
  expect(saved).toMatchObject({ title: "Day-1: Pitch a product", programId: "sales-intern", inherited: false });
  expect((await domain.execute("assessment.brief.get", {}, admin, "")).title).toBe("Day-1 Assignment: Build a Professional 3D Website");

  await domain.execute("assessment.sendMany", { applicationIds: ["eng", "sales"] }, admin, key());
  for (let i = 0; i < 4; i++) await domain.processOutbox();
  const assigned = sent.find(notice => notice.to === "sales@x.test" && notice.status === "assessment-assigned");
  expect(assigned.assessment.handIn).toBe("your pitch video and your slide deck");
  expect(sent.find(notice => notice.to === "eng@x.test" && notice.status === "assessment-assigned").assessment.handIn).toBe("a video walkthrough, your live website and your public GitHub repository");
  const rows = store.collection("test_assessments").rows;
  const sales = rows.find(row => row.applicationId === "sales")!, eng = rows.find(row => row.applicationId === "eng")!;
  expect(sales).toMatchObject({ programId: "sales-intern", title: "Day-1: Pitch a product", checklist: ["Pitch under 3 minutes", "Deck shared with view access"] });
  expect(sales.deliverables.map((item: any) => item.id)).toEqual(["pitchVideo", "slideDeck", "whyThisProduct"]);
  expect(eng.deliverables.map((item: any) => item.id)).toEqual(["videoUrl", "liveUrl", "repoUrl"]);

  // Later edits to the brief don't change an assignment already sent.
  await domain.execute("assessment.brief.save", { programId: "sales-intern", ...salesConfig, title: "Changed title" }, admin, key());
  const mine = await domain.execute("assessment.mine", {}, intern("sales"), "");
  expect(mine.assessment).toMatchObject({ title: "Day-1: Pitch a product" });
  expect(mine.assessment.deliverables.map((item: any) => item.label)).toEqual(["Pitch video", "Slide deck", "Why this product?"]);

  await expect(domain.execute("assessment.submit", { videoUrl: "https://youtu.be/x" }, intern("sales"), key())).rejects.toThrow("pitch video");
  await domain.execute("assessment.submit", { pitchVideo: "https://youtu.be/x", slideDeck: "https://docs.google.com/presentation/d/1" }, intern("sales"), key());
  for (let i = 0; i < 4; i++) await domain.processOutbox();
  const receipt = sent.find(notice => notice.to === "sales@x.test" && notice.status === "assessment-received");
  expect(receipt.assessment.items.map((item: any) => item.label)).toEqual(["Pitch video", "Slide deck"]);

  // Scored on its own three criteria (out of 15).
  await expect(domain.execute("assessment.review", { id: sales._id, decision: "Qualified", scores: { frontend: 5 } }, admin, key())).rejects.toThrow("Persuasion");
  const reviewed = await domain.execute("assessment.review", { id: sales._id, decision: "Qualified", scores: { persuasion: 5, productUnderstanding: 4, clarity: 4 } }, admin, key());
  expect(reviewed.review).toMatchObject({ total: 13, max: 15 });

  // The admin list gives every row its own hand-in items and criteria; the CSV export is built from them.
  const list = await domain.execute("assessment.list", {}, admin, "");
  const listed = (id: string) => list.items.find((item: any) => item.applicationId === id);
  expect(listed("sales").deliverables.map((item: any) => item.label)).toEqual(["Pitch video", "Slide deck", "Why this product?"]);
  expect(listed("sales").criteria.map((item: any) => item.label)).toEqual(["Persuasion", "Product understanding", "Clarity"]);
  expect(listed("sales")).toMatchObject({ submission: { pitchVideo: "https://youtu.be/x" }, review: { scores: { persuasion: 5, productUnderstanding: 4, clarity: 4 } } });
  expect(listed("eng").deliverables.map((item: any) => item.id)).toEqual(["videoUrl", "liveUrl", "repoUrl"]);
  expect(listed("eng").criteria.map((item: any) => item.id)).toEqual(["frontend", "backend", "email", "deployment", "code", "communication"]);

  // Resetting the role's brief makes it use the default again.
  await domain.execute("assessment.brief.save", { programId: "sales-intern", reset: true }, admin, key());
  expect(await domain.execute("assessment.brief.get", { programId: "sales-intern" }, admin, "")).toMatchObject({ inherited: true, title: "Day-1 Assignment: Build a Professional 3D Website" });
});
