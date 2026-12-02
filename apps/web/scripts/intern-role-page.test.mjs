import test from "node:test";
import assert from "node:assert/strict";
import { jobPostingSchema, plainText, roleAcceptsApplications, roleFaqSchema } from "../src/lib/intern/job-posting.mjs";
import { SOFTWARE_ENGINEER_CONTENT } from "../src/lib/intern/roles.mjs";

const now = Date.UTC(2026, 11, 1);
const open = { programEnabled: true, compensationMode: "both", applicationDeadline: "2026-12-20T18:29:59.000Z" };
const role = (extra = {}) => ({ id: "sales-intern", fee: 0, stipend: 8000, enabled: true, publishedAt: "2026-11-30T10:00:00.000Z", content: { ...SOFTWARE_ENGINEER_CONTENT, name: "Sales Intern", description: "## A week\n- **Call** prospects <script>x</script>" }, ...extra });

test("only an open role gets a JobPosting, with stipend, deadline and remote work", () => {
  const posting = jobPostingSchema(role(), open, { now, origin: "https://www.example.test/", organization: { name: "Olentra Technologies", logo: "https://www.example.test/logo.png" } });
  assert.equal(posting["@type"], "JobPosting");
  assert.equal(posting.title, "Sales Intern");
  assert.equal(posting.employmentType, "INTERN");
  assert.equal(posting.jobLocationType, "TELECOMMUTE");
  assert.equal(posting.validThrough, "2026-12-20T18:29:59.000Z");
  assert.equal(posting.datePosted, "2026-11-30");
  assert.equal(posting.baseSalary.value.value, 8000);
  assert.equal(posting.url, "https://www.example.test/careers/intern/sales-intern");
  assert.equal(posting.hiringOrganization.logo, "https://www.example.test/logo.png");
  // Role text is escaped inside the HTML description.
  assert.ok(!posting.description.includes("<script"));
  assert.ok(posting.description.includes("&lt;script"));
  assert.equal(jobPostingSchema(role({ enabled: false }), open, { now }), null);
  assert.equal(jobPostingSchema(role(), { ...open, applicationDeadline: "2026-11-01T00:00:00.000Z" }, { now }), null);
  assert.equal(jobPostingSchema(role(), { ...open, programEnabled: false }, { now }), null);
  assert.equal(jobPostingSchema(role({ stipend: 0 }), open, { now }).baseSalary, undefined);
});

test("applications are open only when the role and the program are switched on, before the deadline", () => {
  assert.equal(roleAcceptsApplications(role(), open, now), true);
  assert.equal(roleAcceptsApplications(role({ fee: null }), open, now), false);
  assert.equal(roleAcceptsApplications(role(), { ...open, applicationDeadline: null }, now), true);
});

test("role FAQs become an FAQPage with plain-text answers", () => {
  const faq = roleFaqSchema({ faq: [{ id: "a", question: "Is it paid?", answer: "**Yes**, see [pay](https://x.test)." }] });
  assert.equal(faq.mainEntity[0].acceptedAnswer.text, "Yes , see pay.");
  assert.equal(roleFaqSchema({ faq: [] }), null);
  assert.equal(plainText("# Title\n\n- one\n- two"), "Title one two");
});

test("a remote role's Google Jobs data and page text name the same countries (India unless the role says otherwise)", () => {
  const posting = jobPostingSchema(role(), open, { now });
  assert.deepEqual(posting.applicantLocationRequirements, { "@type": "Country", name: "India" });
  assert.ok(posting.description.includes("open to applicants located in India."));
  // Content saved before the setting existed has no list: still India.
  const older = role({ content: { ...role().content, seo: { title: "", description: "", keywords: [], ogImageId: "" } } });
  assert.deepEqual(jobPostingSchema(older, open, { now }).applicantLocationRequirements, { "@type": "Country", name: "India" });
  const regional = role({ content: { ...role().content, seo: { ...role().content.seo, applicantCountries: ["India", "Nepal", "Sri Lanka"] } } });
  const many = jobPostingSchema(regional, open, { now });
  assert.deepEqual(many.applicantLocationRequirements.map((place) => place.name), ["India", "Nepal", "Sri Lanka"]);
  assert.ok(many.description.includes("India, Nepal and Sri Lanka"));
  // An on-site role has a place instead.
  const onsite = jobPostingSchema(role({ content: { ...role().content, labels: { ...role().content.labels, workMode: "On-site, Hyderabad" } } }), open, { now });
  assert.equal(onsite.jobLocationType, undefined);
  assert.ok(!onsite.description.includes("fully remote"));
});
