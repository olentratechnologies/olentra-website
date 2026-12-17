// These commands have committed before the WebSocket acknowledgement. Their
// callers either consume the returned record directly or refresh their own
// lists, so they need not block on the larger workspace snapshot.
// Bookmarks refresh their own lists, so the star never waits on the snapshot.
// Quidlo actions change only Quidlo and their own list, never the workspace snapshot.
const backgroundWrites = new Set(["program.configure", "settings.update", "application.bookmark", "quidlo.invite", "quidlo.resend", "quidlo.remove", "quidlo.sync",
  // Slack actions change only the Slack page's lists, never the workspace snapshot.
  "slack.sync", "slack.link", "slack.unlink", "slack.ignore",
  "slack.rules.save", "slack.rules.delete", "slack.channel.create", "slack.usergroup.create", "slack.access.set",
  "slack.settings.save", "slack.invite.send", "slack.messages.saveSettings", "slack.message.send", "slack.keep",
  // Handbook actions change only handbook lists, which refresh themselves.
  "handbook.save", "handbook.publish", "handbook.archive", "handbook.restore", "handbook.delete", "handbook.remind", "handbook.acknowledge", "handbook.duplicate",
  // Attendance setup changes only its own page.
  "attendance.series.save", "attendance.series.check", "attendance.series.enableRegistration", "attendance.registrations.sync", "attendance.registration.setEmail",
  "attendance.session.sync", "attendance.session.finalize", "attendance.session.cancel", "attendance.resolve", "attendance.record.correct", "attendance.series.autoDecisions", "attendance.series.switch",
  "attendance.standup.preview", "attendance.standup.save", "attendance.standup.switch", "attendance.standup.schedule", "attendance.standup.cancelPlan", "attendance.standup.join",
  "attendance.standups.host", "attendance.standups.save",
  // Internship roles refresh their own pages; the workspace's role list follows in the background.
  "program.create", "program.saveDraft", "program.discardDraft", "program.restore", "program.reorder", "program.publish", "program.archive", "program.unarchive", "program.delete",
  "program.careers.saveDraft", "program.careers.discardDraft", "program.careers.restore", "program.careers.publish",
  // Public assignments refresh their own lists and panels.
  "publicAssignment.save", "publicAssignment.archive", "publicAssignment.previewToken", "publicAssignment.send", "publicAssignment.remind", "publicAssignment.extend", "publicAssignment.resend", "publicAssignment.review", "publicAssignment.qualifyMany", "email.retry", "publicAssignment.reopen",
  // Opening a test account's portal changes nothing; deleting one refreshes its own page.
  "testAccount.portalLink", "testAccount.delete",
  // The project library, its assignments, skills and agent keys refresh their own page; assigned projects follow in the background.
  "library.approve", "library.reject", "library.save", "library.retire", "library.restore",
  "assignment.approve", "assignment.dismiss", "assignment.retry", "assignment.takeOver", "assignment.finishWithout", "assignment.cancel",
  "skill.save", "skill.archive", "agentKey.create", "agentKey.revoke", "automation.save", "automation.runNow",
  // A change approved in the portal assistant: its card shows the result; the portal catches up in the background.
  "assistant.approve"]);
const locallyReconciled = new Set(["program.configure", "settings.update"]);
export const canRefreshInternWriteInBackground = method => backgroundWrites.has(method);
export const canReconcileInternWrite = method => locallyReconciled.has(method);

export function reconcileInternWrite(snapshot, actor, method, params, result) {
  // Never merge a response into a different or revoked account's workspace.
  if (!actor || snapshot.account?.id !== actor.id || snapshot.account?.sessionVersion !== actor.sessionVersion || snapshot.account?.role !== actor.role) return snapshot;
  const next = { ...snapshot, data: { ...snapshot.data }, my: { ...snapshot.my } };
  if (method === "program.configure") {
    next.data.programs = snapshot.data.programs.map(program => program.id === result.id ? { ...program, ...result, detail: `Fee ₹${result.fee}, stipend ₹${result.stipend}` } : program);
    next.data.settings = { ...snapshot.data.settings, maxStipend: Math.max(snapshot.data.settings.maxStipend || 0, result.stipend) };
  } else if (method === "settings.update") {
    next.data.settings = { ...snapshot.data.settings, ...params.patch };
  } else return snapshot;
  return next;
}
