import test from "node:test";
import assert from "node:assert/strict";
import { internshipRoleName } from "../src/lib/intern/role-name.mjs";

test("a trailing \"Intern\" is dropped so a sentence doesn't read \"Intern internship\"", () => {
  assert.equal(internshipRoleName("Software Engineer Intern"), "Software Engineer");
  assert.equal(internshipRoleName("SEO & Organic Growth Intern"), "SEO & Organic Growth");
  assert.equal(internshipRoleName("Social Media & Creative Content Intern "), "Social Media & Creative Content");
  assert.equal(internshipRoleName("Business Development intern"), "Business Development");
  assert.equal(`${internshipRoleName("Software Engineer Intern")} internship program`, "Software Engineer internship program");
});

test("names without a trailing \"Intern\" are left alone", () => {
  assert.equal(internshipRoleName("Tech Explorer"), "Tech Explorer");
  assert.equal(internshipRoleName("Internal Tools"), "Internal Tools");
  assert.equal(internshipRoleName("Intern Program Lead"), "Intern Program Lead");
  // Nothing would be left, so the name stays.
  assert.equal(internshipRoleName("Intern"), "Intern");
  assert.equal(internshipRoleName(undefined), "");
  assert.equal(internshipRoleName(null), "");
});
