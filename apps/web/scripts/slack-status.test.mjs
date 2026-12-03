import test from "node:test";
import assert from "node:assert/strict";
import { SLACK_STATUSES, SLACK_STATUS_HELP, SLACK_STATUS_LABELS, slackAdminUrl, slackAgo, slackErrorText, slackProfileUrl, slackSyncedText, slackWorkspaceUrl } from "../src/lib/intern/slack-status.mjs";

test("every Slack status has a label and help, in the server's needs-action-first order", () => {
  assert.deepEqual(SLACK_STATUSES, ["should_deactivate", "not_in_slack", "deactivated", "in_slack"]);
  for (const status of SLACK_STATUSES) {
    assert.ok(SLACK_STATUS_LABELS[status], status);
    assert.ok(SLACK_STATUS_HELP[status], status);
  }
});

test("Slack links are built only from an https workspace address and a Slack user ID", () => {
  assert.equal(slackWorkspaceUrl("https://olentra.slack.com"), "https://olentra.slack.com/");
  assert.equal(slackProfileUrl("https://olentra.slack.com/", "U0123ABCD"), "https://olentra.slack.com/team/U0123ABCD");
  assert.equal(slackAdminUrl("https://olentra.slack.com/?from=portal#members"), "https://olentra.slack.com/admin");
  for (const unsafe of ["javascript:alert(1)", "http://olentra.slack.com/", "https://user:secret@olentra.slack.com/", "not a url", "", null]) {
    assert.equal(slackWorkspaceUrl(unsafe), null, String(unsafe));
    assert.equal(slackProfileUrl(unsafe, "U0123ABCD"), null, String(unsafe));
    assert.equal(slackAdminUrl(unsafe), null, String(unsafe));
  }
  assert.equal(slackProfileUrl("https://olentra.slack.com/", "../admin"), null);
  assert.equal(slackProfileUrl("https://olentra.slack.com/", undefined), null);
});

test("sync times read as plain text", () => {
  const now = Date.parse("2026-12-03T10:00:00Z");
  assert.equal(slackSyncedText(null, now), "Not synced with Slack yet");
  assert.equal(slackSyncedText("2026-12-03T09:59:40Z", now), "Synced with Slack just now");
  assert.equal(slackSyncedText("2026-12-03T09:55:00Z", now), "Synced with Slack 5 min ago");
  assert.equal(slackAgo("2026-12-03T07:00:00Z", now), "3 h ago");
  assert.equal(slackAgo("not a date", now), "");
});

test("a failed command shows the server's message", () => {
  assert.equal(slackErrorText({ ok: false, error: "Slack isn't connected yet." }, "Couldn’t sync."), "Slack isn't connected yet.");
  assert.equal(slackErrorText({ ok: false, error: { code: "CONFLICT", message: "Already linked." } }, "Couldn’t link."), "Already linked.");
  assert.equal(slackErrorText({ ok: false }, "Couldn’t link."), "Couldn’t link.");
});
