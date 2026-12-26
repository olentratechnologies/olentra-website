import assert from "node:assert/strict";
import test from "node:test";
import { BULK_REVIEW_CHUNK, canGiveMoreTime, countWork, earliestExtension, handInCounts, isLate, isRepository, latestSubmission, pickedSubmissions, projectProgress, projectWorkAction, projectWorkName, runBulkReview, submissionDraft, submissionLinks, submissionPayload, withScheme, workStatus, workTitle } from "../src/lib/intern/project-work.mjs";
import { homeKpis, nextSteps } from "../src/lib/intern/portal-home-model.mjs";
import { attentionItems } from "../src/lib/intern/overview-model.mjs";

const NOW = Date.parse("2026-12-22T06:00:00Z");
const whole = { id: "W", kind: "project", projectId: "P", title: "Submit project: Supermarket", status: "Todo", dueOn: "2026-12-23", required: true };
const task = { id: "T", projectId: "P", title: "Set up the repo", status: "Approved", dueOn: "2026-12-20" };
const joined = { application: { status: "Joined" }, intern: { status: "Active" } };

test("a project reads as submitted or not, and never as 0 of 0 tasks", () => {
  assert.equal(workStatus(whole), "Not submitted");
  assert.equal(workStatus({ ...task, status: "Todo" }), "Todo");
  assert.equal(workTitle(whole), "Whole project");
  assert.equal(projectWorkName(whole), "Supermarket");
  assert.equal(projectProgress([whole], "P").label, "Project not submitted yet");
  assert.equal(projectProgress([{ ...whole, status: "Under review" }], "P").label, "Project under review");
  assert.deepEqual([projectProgress([whole, task], "P").label, projectProgress([whole, task], "P").percent], ["1 of 1 task approved · Project not submitted yet", 50]);
  assert.equal(projectProgress([task], "P").label, "1 of 1 task approved");
  assert.equal(projectProgress([], "P").label, "No tasks yet");
  assert.equal(projectProgress([task], "OTHER").whole, null);
});

test("the intern gets one action, or the reason there isn't one", () => {
  const can = (status, extra = {}) => projectWorkAction({ task: { ...whole, status }, ...joined, ...extra });
  assert.deepEqual([can("Todo").can, can("Under review").can, can("Changes requested").can, can("Approved").can], ["submit", "change", "revise", null]);
  assert.equal(can("Approved").reason, "");
  assert.match(can("Todo", { handbookLocked: true }).reason, /acknowledge the handbook/);
  assert.equal(can("Todo", { handbookLocked: true }).href, "/intern/portal/handbook");
  assert.match(can("Todo", { intern: { status: "Paused" } }).reason, /suspended/);
  assert.match(can("Todo", { intern: { status: "Completed" } }).reason, /complete/);
  assert.match(can("Todo", { intern: null }).reason, /once your internship is active/);
  assert.equal(projectWorkAction().can, null);
});

test("a revision starts from the last version, and the form sends only what was filled in", () => {
  const last = { id: "S2", taskId: "W", version: 2, notes: "Done", url: "https://github.com/me/app", links: [{ label: "", url: "https://app.example.com" }], attachmentId: "ATT-1" };
  assert.equal(latestSubmission([{ ...last, id: "S1", version: 1 }, last, { id: "X", taskId: "T", version: 9 }], "W").id, "S2");
  const draft = submissionDraft(last);
  assert.deepEqual(draft.links.map((link) => link.url), ["https://github.com/me/app", "https://app.example.com"]);
  assert.deepEqual(submissionPayload({ ...draft, replace: true }), { notes: "Done", url: "https://github.com/me/app", links: [{ label: "", url: "https://app.example.com" }], attachmentId: "ATT-1", replace: true });
  assert.deepEqual(submissionPayload({ ...submissionDraft(null), notes: " Hi " }), { notes: "Hi", url: "" });
  // The first filled link is the main one, wherever it was typed.
  assert.deepEqual(submissionPayload({ links: [{ url: "" }, { url: "github.com/me/app", label: "Code" }] }), { notes: "", url: "https://github.com/me/app" });
  assert.equal(withScheme("http://x.test"), "http://x.test");
  assert.equal(withScheme("javascript:alert(1)"), "javascript:alert(1)");
  assert.deepEqual(submissionLinks({ url: "javascript:alert(1)", links: [{ url: "https://www.example.com/a" }, { url: "https://b.example.com", label: "Live" }] }), [{ url: "https://www.example.com/a", label: "example.com/a" }, { url: "https://b.example.com", label: "Live" }]);
});

test("home names the project that needs attention and opens it", () => {
  const base = { ...joined, submissions: [], projects: [], offer: null };
  const steps = (tasks) => nextSteps({ my: { ...base, tasks }, journey: { steps: [] }, handbook: { loaded: true, pending: 0 }, worklog: { current: {} }, checkin: { current: {} }, repository: null, standards: { policy: null } }, NOW);
  const due = steps([whole]).find((step) => step.id === "project-due:W");
  assert.deepEqual([due.title, due.href, due.cta], ["Supermarket is due tomorrow", "/intern/portal/projects/P", "Submit project"]);
  assert.equal(steps([{ ...whole, dueOn: "2026-12-20" }]).find((step) => step.id === "overdue").title, "Supermarket is overdue");
  assert.equal(steps([{ ...whole, status: "Changes requested" }]).find((step) => step.id === "changes").title, "Supermarket needs changes");
  assert.equal(steps([{ ...whole, status: "Under review" }]).some((step) => /project-due|overdue/.test(step.id)), false);
  assert.equal(countWork([whole, { ...task, status: "Todo" }]), "2 pieces of work");
  assert.ok(homeKpis({ my: { ...base, tasks: [whole] }, attendancePercent: null }, NOW).some((kpi) => kpi.label === "Work approved"));
});

test("staff see who has submitted, who is late, and the dates one intern can be given", () => {
  assert.deepEqual(handInCounts({ Todo: 18, "Under review": 2, Approved: 1, "Changes requested": 1 }), { review: 2, missing: 18, changes: 1, approved: 1, all: 22, submitted: 4 });
  assert.equal(handInCounts(undefined).all, 0);
  assert.equal(isLate(whole, NOW), false);
  assert.equal(isLate({ ...whole, dueOn: "2026-12-21" }, NOW), true);
  assert.equal(isLate({ ...whole, status: "Approved", dueOn: "2026-12-01", submittedLate: false }, NOW), false);
  assert.equal(canGiveMoreTime({ ...whole, status: "Under review" }), false);
  assert.equal(earliestExtension(whole, { dueOn: "2026-12-31" }, NOW), "2027-01-01");
  assert.equal(earliestExtension(whole, { dueOn: "2026-12-01" }, NOW), "2026-12-22");
});

test("the staff overview counts submissions waiting for a review and late projects", () => {
  const data = { submissions: [{ status: "Submitted" }, { status: "Replaced" }, { status: "Approved" }], tasks: [{ ...whole, dueOn: "2026-12-20" }, { ...whole, dueOn: "2026-12-20" }, { ...task, status: "Todo" }] };
  const titles = attentionItems({ data, can: () => true, now: NOW }).map((item) => item.title);
  assert.ok(titles.includes("1 submission waiting for feedback"), titles.join("; "));
  assert.ok(titles.includes("1 task and 2 project submissions overdue"), titles.join("; "));
});

test("ticked submissions drop out when the intern sends a newer version", () => {
  const waiting = [{ id: "A", submissionVersion: 1 }, { id: "B", submissionVersion: 2 }, { id: "C", submissionVersion: 1 }];
  const { picked, replaced } = pickedSubmissions(waiting, new Map([["A", 1], ["B", 1], ["GONE", 1]]));
  assert.deepEqual([picked.map((item) => item.id), replaced.map((item) => item.id)], [["A"], ["B"]]);
  assert.deepEqual(pickedSubmissions(undefined, undefined), { picked: [], replaced: [] });
});

test("a bulk review goes out in chunks, and stops with what was done when one fails", async () => {
  const tasks = Array.from({ length: BULK_REVIEW_CHUNK + 5 }, (_, i) => ({ id: `T${i}`, submissionVersion: 1 }));
  const sizes = [], steps = [];
  const fine = await runBulkReview(tasks, async (items) => { sizes.push(items.length); return { ok: true, data: { taskIds: items.slice(1).map((item) => item.taskId), skipped: [{ taskId: items[0].taskId, reason: "Newer" }] } }; }, (done) => steps.push(done));
  assert.deepEqual([sizes, steps], [[BULK_REVIEW_CHUNK, 5], [BULK_REVIEW_CHUNK, BULK_REVIEW_CHUNK + 5]]);
  assert.deepEqual([fine.reviewed.length, fine.skipped.length, fine.error], [BULK_REVIEW_CHUNK + 3, 2, ""]);
  let calls = 0;
  const broken = await runBulkReview(tasks, async (items) => { if (++calls === 2) throw new Error("offline"); return { ok: true, data: { taskIds: items.map((item) => item.taskId) } }; });
  assert.deepEqual([broken.reviewed.length, broken.error], [BULK_REVIEW_CHUNK, "The connection was lost. Please try again."]);
  assert.equal((await runBulkReview(tasks, async () => ({ ok: false, error: "Only an admin can approve submitted work." }))).error, "Only an admin can approve submitted work.");
});

test("quick links tell repositories from other links, by the site's real address", () => {
  assert.deepEqual(["https://github.com/me/app", "https://www.gitlab.com/me/app", "https://bitbucket.org/me/app"].map(isRepository), [true, true, true]);
  assert.deepEqual(["https://github.com.evil.example/me", "https://notgithub.com/me", "https://app.example.com/github.com", "", undefined].map(isRepository), [false, false, false, false, false]);
  const links = submissionLinks({ url: "https://github.com/me/app", links: [{ label: "Live site", url: "https://app.example.com" }, { label: "Bad", url: "javascript:alert(1)" }] });
  assert.deepEqual(links.map((link) => link.label), ["github.com/me/app", "Live site"]);
  assert.deepEqual(submissionLinks({ url: "", links: [], attachmentId: "ATT-1" }), []);
});
