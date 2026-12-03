import test from "node:test";
import assert from "node:assert/strict";
import {
  SLACK_ACCESS_STATUS_LABELS, SLACK_STATUSES, SLACK_STATUS_HELP, SLACK_STATUS_LABELS, slackAccessSummary, slackAccessWhy, slackAdminUrl, slackAgo, slackAudienceText,
  slackChannelName, slackCount, slackErrorText, slackGroupHandle, slackProfileUrl, slackReasonText, slackSyncText, slackSyncedText, slackTargetLabel, slackWorkspaceUrl,
} from "../src/lib/intern/slack-status.mjs";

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

test("an access rule's audience reads in words, and an empty one means every intern", () => {
  const options = {
    programs: [{ id: "software-engineer", name: "Software Engineer Intern" }, { id: "business-development", name: "Business Development Intern" }],
    schedules: [{ id: "full_time", label: "Full-time" }, { id: "part_time", label: "Part-time" }],
    batches: ["Batch 1", "Batch 2"],
  };
  assert.equal(slackAudienceText({ programIds: [], schedules: [], batches: [] }, options), "Every intern");
  assert.equal(slackAudienceText(undefined, options), "Every intern");
  assert.equal(slackAudienceText({ programIds: ["software-engineer"], schedules: ["full_time"], batches: ["Batch 2"] }, options), "Software Engineer Intern · Full-time · Batch 2");
  // Both schedules are the same as none; several roles or batches read as "or".
  assert.equal(slackAudienceText({ programIds: ["software-engineer", "business-development"], schedules: ["full_time", "part_time"], batches: [] }, options), "Software Engineer Intern or Business Development Intern");
  assert.equal(slackAudienceText({ batches: ["Batch 1", "Batch 2", "Batch 3"] }, options), "Batch 1, Batch 2 or Batch 3");
  // A role that no longer exists still shows, by its ID; schedules have names without options too.
  assert.equal(slackAudienceText({ programIds: ["old-role"], schedules: ["part_time"] }), "old-role · Part-time");
});

test("each channel or group on an intern's list says where it stands and why", () => {
  for (const status of ["in", "adding", "left", "error", "removing", "excluded", "not_added"]) assert.ok(SLACK_ACCESS_STATUS_LABELS[status], status);
  assert.equal(slackReasonText([{ type: "rule", id: "SLR-1", name: "Engineers" }]), "From the rule “Engineers”");
  assert.equal(slackReasonText([{ type: "rule", id: "SLR-1", name: "Engineers" }, { type: "rule", id: "SLR-2", name: "Every intern" }, { type: "manual" }]), "From the rules “Engineers” and “Every intern”; added by hand");
  assert.equal(slackReasonText([{ type: "rule", name: "A" }, { type: "rule", name: "B" }, { type: "rule", name: "C" }]), "From the rules “A”, “B” and “C”");
  assert.equal(slackReasonText([{ type: "manual" }]), "Added by hand");
  assert.equal(slackReasonText(null), "");
  assert.equal(slackAccessWhy({ status: "adding", reasons: [{ type: "manual" }] }), "Added by hand");
  assert.equal(slackAccessWhy({ status: "excluded", reasons: [], byRule: true }), "An access rule includes it, but an admin took them out");
  assert.equal(slackAccessWhy({ status: "in", reasons: [], byRule: false }), "Not from a rule: they were already in it");
  assert.equal(slackAccessWhy({ status: "removing", reasons: [], byRule: false }), "No rule includes it now");

  // The server names a channel or group Slack no longer lists by its bare ID.
  assert.equal(slackTargetLabel("channel", "#interns"), "#interns");
  assert.equal(slackTargetLabel("usergroup", "@engineers"), "@engineers");
  assert.equal(slackTargetLabel("channel", "C0123ABCD"), "Unknown channel");
  assert.equal(slackTargetLabel("usergroup", "S0123ABCD"), "Unknown user group");
});

test("the Interns tab sums up each intern's channels and groups", () => {
  assert.equal(slackAccessSummary(null), null);
  assert.equal(slackAccessSummary({ wanted: 0, done: 0, waiting: 0, problems: 0 }), null);
  const all = slackAccessSummary({ wanted: 3, done: 3, waiting: 0, problems: 0 });
  assert.equal(all.text, "3 of 3");
  assert.equal(all.parts[0].tone, "ok");
  assert.equal(all.title, "In 3 of the 3 channels and groups they should be in.");
  assert.equal(slackAccessSummary({ wanted: 3, done: 2, waiting: 1, problems: 0 }).text, "2 of 3 · 1 waiting");
  const failed = slackAccessSummary({ wanted: 1, done: 0, waiting: 0, problems: 1 });
  assert.equal(failed.text, "0 of 1 · 1 couldn’t be added");
  assert.equal(failed.parts.at(-1).tone, "warning");
  assert.equal(slackAccessSummary({ wanted: 2, done: 1, waiting: 0, problems: 0 }).title, "In 1 of the 2 channels and groups they should be in; left 1 by themselves.");
  assert.equal(slackAccessSummary({ wanted: 1, done: 1, waiting: 0, problems: 0 }).title, "In 1 of the 1 channel or group they should be in.");
});

test("Sync now's message mentions channel and group changes only when there are some", () => {
  assert.equal(slackSyncText({ members: 14, linked: 0, access: null }), "Synced with Slack: 14 members in the workspace.");
  assert.equal(slackSyncText({ members: 1, linked: 2, access: { added: 0, removed: 0, errors: 0, waiting: 0, paused: 0 } }), "Synced with Slack: 1 member in the workspace, 2 newly matched by email.");
  assert.equal(
    slackSyncText({ members: 14, linked: 0, access: { added: 3, removed: 1, errors: 1, waiting: 2, paused: 0 } }),
    "Synced with Slack: 14 members in the workspace. Channels and groups: 3 added, 1 taken out, 1 failed, 2 waiting for the next sync.",
  );
  assert.match(slackSyncText({ members: 14, access: { added: 0, removed: 0, errors: 0, waiting: 0, paused: 34 } }), /Removals are paused: 34 people would be taken out at once\./);
  assert.equal(slackCount(1, "person", "people"), "1 person");
  assert.equal(slackCount(1200, "member"), "1,200 members");
});

test("new channel names and @handles are shown as Slack will make them", () => {
  assert.equal(slackChannelName("Batch 3 Interns!"), "batch-3-interns");
  assert.equal(slackChannelName("  --Design   Review--  "), "design-review");
  assert.equal(slackChannelName("!!!"), "");
  assert.equal(slackChannelName("a".repeat(90)).length, 80);
  assert.equal(slackGroupHandle("@Batch 3"), "batch-3");
  assert.equal(slackGroupHandle("@design.team_2027 interns"), "design.team_2027-inte");
  assert.equal(slackGroupHandle(null), "");
});
