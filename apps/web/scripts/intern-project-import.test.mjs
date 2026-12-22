import assert from "node:assert/strict";
import test from "node:test";
import { plainText, readDate, readProjectFile } from "../src/lib/intern/project-import.mjs";

test("a normal project file fills every field", () => {
  const file = "# AI **Resume** Screener\r\n\r\nDue: 2027-01-15\r\n\r\nBuild a tool that [ranks](https://x.test) resumes\r\nfor `recruiters`.\r\n\r\n## Week 1\r\n- Research\r\n\r\n| A | B |\r\n|---|---|\r\n| 1 | 2 |\r\n";
  const result = readProjectFile(file, "x.md");
  assert.equal(result.name, "AI Resume Screener");
  assert.equal(result.description, "Build a tool that ranks resumes for recruiters.");
  assert.equal(result.dueOn, "2027-01-15");
  assert.ok(result.plan.startsWith("Due: 2027-01-15\n\nBuild a tool"));
  assert.ok(result.plan.endsWith("| 1 | 2 |"));
  assert.ok(!result.plan.includes("# AI"));
});

test("without a heading the file name is the project name, and code is never read as text", () => {
  const result = readProjectFile("```sh\n# not a title\nDue: 2027-01-01\n```\n\n## Goal\n\n- a list\n\nShort.\n\nThe first real paragraph here.", "food-delivery_app.md");
  assert.deepEqual({ ...result, plan: "" }, { name: "Food delivery app", description: "The first real paragraph here.", plan: "", dueOn: "" });
  assert.ok(result.plan.startsWith("```sh\n# not a title"));
});

test("front matter and underlined titles work, and a plain rule at the top isn't front matter", () => {
  const front = readProjectFile("---\ntitle: \"Food App\"\ndue: 15 January 2027\n---\n\nAn app for ordering food nearby.", "x.md");
  assert.deepEqual(front, { name: "Food App", description: "An app for ordering food nearby.", plan: "An app for ordering food nearby.", dueOn: "2027-01-15" });
  assert.equal(readProjectFile("My Title\n===\n\nSomething long enough.", "x.md").name, "My Title");
  assert.ok(readProjectFile("---\nJust some prose here\n---\n", "abc.md").plan.includes("Just some prose here"));
});

test("text too long for its field is cut at a word; an empty file fills only the name", () => {
  const long = readProjectFile(`# ${"word ".repeat(60)}\n\n${"text ".repeat(300)}`, "x.md");
  assert.ok(long.name.length <= 100 && long.name.endsWith("word…"));
  assert.ok(long.description.length <= 600 && long.description.endsWith("text…"));
  assert.deepEqual(readProjectFile("", "plan.md"), { name: "Plan", description: "", plan: "", dueOn: "" });
});

test("dates: common ways to write them, day first, and never a made-up date", () => {
  for (const value of ["2027-01-15", "15/01/2027", "15-1-2027", "15 January 2027", "15th Jan 2027", "January 15, 2027", "Jan 15th 2027"]) assert.equal(readDate(value), "2027-01-15", value);
  for (const value of ["2027-02-30", "13 weeks", "soon", "", "15 Foo 2027"]) assert.equal(readDate(value), "", value);
  for (const line of ["**Due date:** 2027-01-15", "- Deadline: 15 Jan 2027", "**Due:** 2027-01-15"]) assert.equal(readProjectFile(line, "abc.md").dueOn, "2027-01-15", line);
  assert.equal(plainText("a snake_case_name and *this*"), "a snake_case_name and this");
});
