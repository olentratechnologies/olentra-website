import test from "node:test";
import assert from "node:assert/strict";
import { nextRoleWindowChange, roleWindow, soonestOpenDeadline } from "../src/lib/intern/role-window.mjs";
import { isApplicationWindowOpen, nextApplicationWindowChange, publicRolePhase } from "../src/lib/intern/application-deadline.mjs";
import { jobPostingSchema, roleAcceptsApplications } from "../src/lib/intern/job-posting.mjs";
import { describeAudit } from "../src/lib/intern/audit-labels.mjs";

const now = Date.parse("2026-12-05T06:00:00Z");
const at = (hours) => new Date(now + hours * 3_600_000).toISOString();
const on = { programEnabled: true, compensationMode: "both", applicationDeadline: null };
const track = (window, extra = {}) => ({ id: "seo", enabled: true, status: "published", fee: 0, stipend: 0, ...extra, ...(window ? { window } : {}) });

test("each track's phase follows its own window and the clock", () => {
  const program = track({ mode: "custom", opensAt: at(2), closesAt: at(10), extension: null });
  assert.equal(roleWindow(program, on, now).phase, "upcoming");
  assert.equal(roleWindow(program, on, now + 3 * 3_600_000).phase, "open");
  assert.equal(roleWindow(program, on, now + 10 * 3_600_000).phase, "closed");
  assert.equal(roleWindow(track(null, { enabled: false }), on, now).phase, "off");
  assert.equal(roleWindow(program, { ...on, programEnabled: false }, now).phase, "off");
});

test("a server without per-track windows still follows the program deadline", () => {
  assert.equal(roleWindow(track(), { ...on, applicationDeadline: at(-1) }, now).phase, "closed");
  assert.deepEqual(roleWindow(track(), { ...on, applicationDeadline: at(5) }, now), { mode: "inherit", phase: "open", opensAt: null, closesAt: at(5), extension: null, nextChangeAt: Date.parse(at(5)) });
});

test("the page re-renders at the next change and counts down to the soonest open deadline", () => {
  const programs = [track({ mode: "custom", opensAt: at(3), closesAt: at(30) }), track({ mode: "custom", opensAt: null, closesAt: at(8) }), track({ mode: "custom", opensAt: null, closesAt: at(20) })];
  assert.equal(nextRoleWindowChange(programs, on, now), Date.parse(at(3)));
  assert.equal(soonestOpenDeadline(programs, on, now), Date.parse(at(8)));
  assert.equal(soonestOpenDeadline([], on, now), null);
});

test("the site-wide window is open while any track is", () => {
  const window = { programEnabled: true, applicationDeadline: at(-100), roles: [{ id: "a", phase: "open", opensAt: null, closesAt: at(-1) }, { id: "b", phase: "upcoming", opensAt: at(2), closesAt: at(9) }] };
  assert.equal(isApplicationWindowOpen(window, now), false);
  assert.equal(isApplicationWindowOpen(window, now + 3 * 3_600_000), true);
  assert.equal(nextApplicationWindowChange(window, now), Date.parse(at(2)));
  assert.equal(publicRolePhase({ phase: "off" }, true, now), "off");
  assert.equal(isApplicationWindowOpen({ ...window, programEnabled: false }, now + 3 * 3_600_000), false);
  // Older server: no roles list.
  assert.equal(isApplicationWindowOpen({ programEnabled: true, applicationDeadline: at(1) }, now), true);
});

test("role pages and Google Jobs use the track's own deadline", () => {
  const role = { ...track({ mode: "custom", opensAt: null, closesAt: at(48) }), content: { name: "SEO Intern", summary: "Grow." }, publishedAt: at(-24) };
  const settings = { ...on, applicationDeadline: at(-1) };
  assert.equal(roleAcceptsApplications(role, settings, now), true);
  assert.equal(jobPostingSchema(role, settings, { now }).validThrough, at(48));
  assert.equal(roleAcceptsApplications({ ...role, window: { mode: "custom", opensAt: at(1), closesAt: at(48) } }, settings, now), false);
});

test("window changes read as sentences in the audit log", () => {
  assert.match(describeAudit({ action: "program.launched", detail: { name: "SEO", opensAt: null, closesAt: "2026-12-26T18:29:00.000Z" } }), /^Opened SEO for applications, open now, closing 26 Dec, 11:59 (am|pm|AM|PM) IST$/);
  assert.equal(describeAudit({ action: "program.windowSet", detail: { name: "SEO", enabled: false } }), "Closed applications for SEO");
  assert.equal(describeAudit({ action: "program.windowClosed", detail: { name: "SEO" } }), "SEO reached its deadline and closed");
  assert.equal(describeAudit({ action: "program.defaultsSet", detail: { programEnabled: true } }), "Switched the internship program on");
});
