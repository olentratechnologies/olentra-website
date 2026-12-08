import { expect, test } from "bun:test";
import { AssessmentConfigError, DEFAULT_DELIVERABLES, handInSentence, normalizeAssessmentConfig } from "../../src/modules/public-assignments/assignment-config.mjs";
import { extendedDueAt, validateDeliverables } from "../../src/modules/public-assignments/assignment-defaults";

/** What an assignment asks for (hand-in items, scoring, self-check), as public assignments use it. */
const salesConfig = {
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
  expect(normalizeAssessmentConfig({}).deliverables).toEqual(DEFAULT_DELIVERABLES.map((item: any) => ({ ...item })));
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
});

test("link checks on the original three links", () => {
  const links = { videoUrl: "https://www.loom.com/share/abc", liveUrl: "https://my-3d-site.vercel.app", repoUrl: "https://github.com/ana/3d-site" };
  expect(validateDeliverables({ ...links, repoUrl: "https://github.com/ana/3d-site.git" }).repoUrl).toBe("https://github.com/ana/3d-site.git");
  expect(() => validateDeliverables({ ...links, videoUrl: "" })).toThrow(/video link/);
  expect(() => validateDeliverables({ ...links, liveUrl: "http://site.example" })).toThrow(/https/);
  expect(() => validateDeliverables({ ...links, repoUrl: "https://github.com/ana" })).toThrow(/repository/);
  expect(() => validateDeliverables({ ...links, liveUrl: "https://github.com/ana/3d-site" })).toThrow(/deployed site/);
});

test("more time counts from the later of the deadline and now", () => {
  const now = Date.parse("2030-01-10T12:00:00.000Z");
  expect(extendedDueAt("2030-01-11T12:00:00.000Z", 24, now)).toBe("2030-01-12T12:00:00.000Z");
  expect(extendedDueAt("2030-01-09T12:00:00.000Z", 12, now)).toBe("2030-01-11T00:00:00.000Z");
  expect(extendedDueAt("", 48, now)).toBe("2030-01-12T12:00:00.000Z");
});
