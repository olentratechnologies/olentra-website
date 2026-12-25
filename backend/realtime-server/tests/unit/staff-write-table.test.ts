import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MORE_LOOKUPS } from "../../src/modules/staff-access/more-lookups";
import { STAFF_API_READS } from "../../src/modules/staff-access/read-table";
import { checkFields, fieldsSchema, type FieldSpec } from "../../src/modules/staff-access/write-rules";
import { DASHBOARD_ONLY, STAFF_CHANGES } from "../../src/modules/staff-access/write-table";

import { pins as applications } from "./staff-pins/applications";
import { pins as interns } from "./staff-pins/interns";
import { pins as offers } from "./staff-pins/offers";
import { pins as content } from "./staff-pins/content";
import { pins as connected } from "./staff-pins/connected";
import { pins as sensitive } from "./staff-pins/sensitive";

/**
 * The change table (modules/staff-access/write-table.ts) is pinned here on purpose. An admin passes
 * every permission check, so this list is what limits the AI. Changing a level or a param means
 * changing it here too, and saying why in the review.
 */

const PINS = [applications, interns, offers, content, connected, sensitive], table = Object.entries(STAFF_CHANGES);
const named = (params: Readonly<Record<string, unknown>>, required: readonly string[] = []) => Object.keys(params).map(param => param + (required.includes(param) ? "!" : "")).join(" ");

test("the change table is exactly the reviewed one", () => {
  const now = Object.fromEntries(table.map(([name, rule]) => [name, `${rule.level} ${rule.test} ${rule.repeat} | ${rule.methods.join(" ")} | ${named(rule.params, rule.required)}`]));
  expect(now).toEqual(Object.assign({}, ...PINS.map(area => area.changes)));
});

test("every action can be found and understood", () => {
  for (const [name, rule] of table) {
    expect(name).toMatch(/^[a-z][a-z0-9_]{2,63}$/);
    expect(`${name}: ${rule.title.length <= 60 && rule.description.length <= 420 && /[.]$/.test(rule.description) && !!rule.page}`).toBe(`${name}: true`);
    for (const param of [...Object.keys(rule.params), ...(rule.required ?? [])]) { expect(param).toMatch(/^[a-z][a-z0-9_]*$/); expect(`${name}.${param}: ${Object.hasOwn(rule.params, param)}`).toBe(`${name}.${param}: true`); }
    expect(JSON.stringify(fieldsSchema(rule.params, rule.required)).length).toBeLessThan(6000);
  }
  expect(Object.isFrozen(STAFF_CHANGES)).toBe(true);
});

test("nothing that notifies, decides or deletes for others runs at once", () => {
  // Everything that runs without a card. Each was read end to end: staff see it, nobody is told, it can be undone.
  expect(table.filter(([, rule]) => rule.level === "now").map(([name]) => name)).toEqual(PINS.flatMap(area => area.atOnce.map(([name]) => name)));
});

test("a value is checked, copied and never passed on as it came", () => {
  const fields: Record<string, FieldSpec> = {
    note: { type: "prose", max: 20 }, email: { type: "email" }, url: { type: "url" }, rate: { type: "number", min: 0, max: 5 },
    list: { type: "list", of: { type: "id" }, max: 2 }, map: { type: "map", of: { type: "int", min: 0, max: 5 }, max: 2 }, inner: { type: "object", fields: { day: { type: "day" } }, required: ["day"] },
  };
  const ok = (sent: unknown) => checkFields("x", fields, [], sent), bad = (sent: unknown) => { try { ok(sent); return "accepted"; } catch (error: any) { return error.code; } };
  expect(ok({ note: " a\r\nb\t", email: "A@Example.TEST", url: "https://example.test/a?b=1", rate: 2.5, list: ["OL-1"], map: { a: 1 }, inner: { day: "2026-12-26" } }))
    .toEqual({ note: "a\nb", email: "a@example.test", url: "https://example.test/a?b=1", rate: 2.5, list: ["OL-1"], map: { a: 1 }, inner: { day: "2026-12-26" } });
  for (const sent of [
    { note: "x".repeat(21) }, { note: "a\u0000" }, { note: 5 }, { email: "a@b" }, { email: "a@example.test, b@example.test" }, { email: "a@example.test\nBcc: b@example.test" }, { url: "javascript:alert(1)" }, { url: "ftp://a.test" }, { url: "https://a.test/ b" },
    { rate: NaN }, { rate: "2" }, { rate: 6 }, { list: [] }, { list: ["a", "b", "c"] }, { list: ["a", "a"] }, { list: [{ $ne: null }] }, { list: "a" }, { map: {} }, { map: { "a.b": 1 } }, { map: { $set: 1 } }, { map: JSON.parse('{"__proto__": 1}') },
    { inner: {} }, { inner: { day: "2026-02-30" } }, { inner: { day: "2026-12-26", more: 1 } }, { other: 1 }, JSON.parse('{"__proto__": {"note": "x"}}'), [], "x", null,
  ]) expect(`${JSON.stringify(sent)}: ${bad(sent)}`).toBe(`${JSON.stringify(sent)}: INVALID_REQUEST`);
  expect(() => checkFields("x", fields, ["note"], { note: " " })).toThrow("needs");
  expect(() => checkFields("x", fields, ["note"], {})).toThrow("needs");
});

// ---- A to Z ----

/** Only a candidate or intern may do these, about themselves. */
const CANDIDATE_ONLY = `application.submit application.withdraw offer.accept offer.decline offer.confirmPolicy offer.revision.accept offer.revision.decline activity.mine onboarding.save onboarding.submit onboarding.document profile.update
  submission.create task.start resource.complete checkin.submit feedback.submit feedback.mine story.submit story.setPhoto story.withdraw story.mine handbook.acknowledge handbook.mine handbook.read warnings.acknowledge warnings.mine worklog.submit worklog.mine
  activity.notice.acknowledge activity.notice.get attendance.mine attendance.registration.setEmail github.resendMine projectRequest.ask projectRequest.mine publicAssignment.start publicAssignment.submit publicAssignment.view invite.check preview.read
  assistant.approve assistant.cancel assistant.delete assistant.feedback assistant.forget assistant.help assistant.history assistant.list assistant.open assistant.reject assistant.send assistant.speak assistant.status assistant.voicePreview`.split(/\s+/);
/** The assistant itself, and the plumbing of open dashboard pages. */
const PLUMBING = `staffAssistant.approve staffAssistant.cancel staffAssistant.delete staffAssistant.feedback staffAssistant.forget staffAssistant.history staffAssistant.list staffAssistant.open staffAssistant.reject staffAssistant.send staffAssistant.stats staffAssistant.status
  activity.subscribe activity.unsubscribe insights.subscribe insights.unsubscribe files.subscribe intern.snapshot auth.authenticate story.public`.split(/\s+/);
/** Built in a later stage of the plan. This list only ever gets shorter, and is empty when the plan is done. */
const LATER = `activity.add activity.feed activity.history activity.live activity.settings.get activity.settings.save activity.timeline agentKey.list agentKey.setConnection analytics.get announcement.send applicant.erase application.aiQueue
  application.submitTest assignment.approve assignment.cancel assignment.dismiss assignment.finishWithout assignment.list assignment.retry assignment.takeOver assistant.stats assistantSettings.get assistantSettings.save
  attendance.identity attendance.record.correct attendance.registrations attendance.registrations.sync attendance.resolve attendance.series.autoDecisions attendance.series.check attendance.series.enableRegistration
  attendance.series.save attendance.series.switch attendance.session.cancel attendance.session.finalize attendance.session.sync attendance.standup.cancelPlan attendance.standup.free attendance.standup.preview attendance.standup.save
  attendance.standup.schedule attendance.standup.switch attendance.standups.save attendance.standups.times audit.list automatedEmail.list automatedEmail.preview automatedEmail.reset automatedEmail.save automatedEmail.view
  automation.get automation.runNow automation.save automation.staffOptions batchWelcome.move batchWelcome.preview batchWelcome.retry batchWelcome.send batchWelcome.sendNewcomers batchWelcome.status batchWelcome.test
  certificate.generate checkin.reply customEmail.latest customEmail.send customEmail.status email.retry feedback.summary github.accounts github.adopt github.checkLink github.disconnect github.linkAccount github.repositories
  github.resend github.setAccount github.unlinkAccount handbook.archive handbook.delete handbook.duplicate handbook.publish handbook.remind handbook.restore handbook.save intern.assignMentor intern.insights intern.skillProfile
  intern.update interview.cancel interview.schedule invite.create invite.list invite.reissue invite.revoke library.approve library.get library.list library.reject library.restore library.retire library.save media.delete media.list
  media.update meeting.ended meeting.started message.list message.send notification.list notification.markRead offer.enrollDirect offer.extend offer.extendMany offer.notifyExpired offer.preview offer.remind offer.revise
  offer.revision.withdraw offer.send onboarding.approve onboarding.approveMany onboarding.remind onboarding.remindAll onboarding.reviewDocument program.archive program.careers.discardDraft program.careers.get program.careers.publish
  program.careers.restore program.careers.saveDraft program.configure program.create program.createBatch program.delete program.discardDraft program.extendDeadline program.extendWindow program.launch program.publish program.reorder
  program.restore program.revisions program.saveDraft program.setBatchRouting program.setResultsShared program.setTerms program.setWindow program.unarchive project.assign project.copyMany project.create project.delete
  project.link.access project.link.delete project.link.history project.link.members project.link.overrides project.link.save project.link.shareTeam project.link.unshareTeam project.plan.save project.removeMember project.update
  projectRequest.approveAndAssign projectRequest.cancel projectRequest.create projectRequest.get projectRequest.list projectRequest.options projectRequest.retry publicAssignment.aiBackfill publicAssignment.aiQueue
  publicAssignment.aiRerun publicAssignment.archive publicAssignment.eligible publicAssignment.extend publicAssignment.get publicAssignment.qualifyMany publicAssignment.remind publicAssignment.reopen publicAssignment.resend
  publicAssignment.review publicAssignment.save publicAssignment.send quidlo.invite quidlo.list quidlo.remove quidlo.resend quidlo.sync requestSetup.get requestSetup.saveCategory requestSetup.saveSettings resource.delete
  resource.save role.create role.list role.update settings.update skill.archive skill.list skill.save slack.access slack.access.set slack.batches slack.batches.create slack.batches.settings slack.channel.create slack.ignore
  slack.invite.send slack.keep slack.link slack.list slack.message.send slack.message.status slack.messages slack.messages.saveSettings slack.overview slack.rules.delete slack.rules.list slack.rules.save slack.settings.save
  slack.sync slack.targets slack.unlink slack.unmatched slack.usergroup.create slack.workspace.switch staff.invite staff.list staff.mentors staff.resendInvite staff.update story.list story.review submission.review
  submission.reviewMany task.create task.createMany task.delete task.remind task.update team.addMembers team.announcement.delete team.announcement.save team.archive team.assignProject team.create team.createMany
  team.milestone.delete team.milestone.save team.moveMember team.plan team.removeMember team.restore team.setMentor team.settings team.settings.save team.unassignProject team.update template.delete template.save testAccount.delete
  testAccount.list warnings.check warnings.excuse warnings.issue warnings.pause warnings.policy.get warnings.policy.save warnings.resume warnings.withdraw`.split(/\s+/);

/** Every command the portal knows: what the backend compares `method` with, and what the staff policy lists. */
function commands() {
  const src = join(import.meta.dir, "../../src"), found = new Set<string>();
  for (const file of readdirSync(src, { recursive: true }) as string[]) {
    if (!file.endsWith(".ts")) continue;
    const code = readFileSync(join(src, file), "utf8");
    for (const match of code.matchAll(/(?:method === |case )"([a-z][A-Za-z]+(?:\.[A-Za-z]+)+)"/g)) found.add(match[1]!);
    if (/(access\/policy|team-methods|command-dispatcher)\.ts$/.test(file)) for (const match of code.matchAll(/"([a-z][A-Za-z]+(?:\.[A-Za-z]+)+)": \[/g)) found.add(match[1]!);
    // `const names = new Set([...])` and `[...].includes(method)`, which is how a module says what it answers.
    for (const list of code.matchAll(/new Set(?:<string>)?\(\[([^\]]+)\]|\[([^\]]+)\]\.includes\(method\)/g)) for (const match of (list[1] ?? list[2])!.matchAll(/"([a-z][A-Za-z]+(?:\.[A-Za-z]+)+)"/g)) found.add(match[1]!);
  }
  return [...found].sort();
}

test("every portal command is a lookup, a change, or left out for a reason", () => {
  const known = commands(), places: [string, Iterable<string>][] = [
    ["lookup", new Set([...Object.keys(STAFF_API_READS), ...Object.values(MORE_LOOKUPS).map(entry => entry.method)])], ["change", new Set(table.flatMap(([, rule]) => rule.methods))], ["dashboard only", DASHBOARD_ONLY.flatMap(entry => entry.methods)],
    ["candidate only", CANDIDATE_ONLY], ["plumbing", PLUMBING], ["later", LATER],
  ];
  const where = new Map<string, string[]>();
  for (const [place, methods] of places) for (const method of methods) where.set(method, [...(where.get(method) ?? []), place]);
  expect(known.length).toBeGreaterThan(400);
  expect(known.filter(method => !where.has(method))).toEqual([]);
  // "Left out" and "can be done" never both, and nothing waits for later that is there already.
  expect([...where].filter(([, list]) => list.length > 1 && list.join() !== "lookup,change").map(([method, list]) => `${method}: ${list}`)).toEqual([]);
  // No list names a command that doesn't exist.
  expect([...where.keys()].filter(method => !known.includes(method))).toEqual([]);
});

test("the further lookups are exactly the reviewed ones, and keep only fields that may leave", () => {
  const lookups = Object.entries(MORE_LOOKUPS);
  expect(Object.fromEntries(lookups.map(([name, entry]) => [name, `${entry.method} ${[entry.test.kind, "param" in entry.test ? entry.test.param : "", "record" in entry.test ? entry.test.record : ""].filter(Boolean).join(" ")} | ${named(entry.params ?? {}, entry.required)}`]))).toEqual(Object.assign({}, ...PINS.map(area => area.lookups)));
  for (const [name, entry] of lookups) {
    expect(name).toMatch(/^[a-z][a-z0-9_]{2,63}$/);
    expect(`${name}: ${entry.title.length <= 60 && entry.description.length <= 420 && /[.]$/.test(entry.description) && entry.keep.length > 0}`).toBe(`${name}: true`);
    for (const path of entry.keep) expect(`${name} ${path}`).not.toMatch(/(^|\.)(phone|location|ip|userAgent|password|token|secret|accountId|actorId|attachmentId|imageId|resumeAttachmentId|joinUrl|startUrl|hostUrl|passcode|meetingUrl|inviteUrl|zoomMeetingId)$/i);
    // Commands the portal answers a lookup's params with a change for are never sent: see NEVER_PARAMS in staff-api.ts.
    for (const param of [...Object.keys(entry.params ?? {}), ...Object.keys(entry.fixed ?? {})]) expect(`${name} ${param}`).not.toMatch(/ (testMode|signedFrom|apply|refresh|opened)$/);
  }
});
