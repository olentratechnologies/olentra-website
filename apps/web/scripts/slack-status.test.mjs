import test from "node:test";
import assert from "node:assert/strict";
import {
  SLACK_ACCESS_STATUS_LABELS, SLACK_RECIPIENT_REASONS, SLACK_STATUSES, SLACK_STATUS_HELP, SLACK_STATUS_LABELS, SLACK_STATUS_TABS, slackAccessSummary, slackAccessWhy, slackAddDays, slackAdminUrl, slackAgo, slackAudienceText,
  slackCanInvite, slackCanMessage, slackFillMessage, slackMessageCountsText, slackMessageProblem, slackMessageSentText, slackMessageState, slackUnknownPlaceholders, slackUnlinkText, slackChannelName, slackCount, slackErrorText, slackGroupHandle, slackInviteBlock, slackInviteLinkValid, slackInviteResultText, slackInviteText, slackInviteeRows,
  slackLinkStatus, slackPortalView, slackProfileUrl, slackReasonText, slackSyncText, slackSyncedText, slackTargetLabel, slackToday, slackWorkspaceUrl,
} from "../src/lib/intern/slack-status.mjs";

test("every Slack status has a label and help, in the server's needs-action-first order", () => {
  assert.deepEqual(SLACK_STATUSES, ["should_deactivate", "not_in_slack", "invited", "deactivated", "kept", "in_slack"]);
  for (const status of SLACK_STATUSES) {
    assert.ok(SLACK_STATUS_LABELS[status], status);
    assert.ok(SLACK_STATUS_TABS[status], status);
    assert.ok(SLACK_STATUS_HELP[status], status);
  }
  assert.equal(SLACK_STATUS_LABELS.invited, "Invite sent");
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
  assert.equal(slackAudienceText({ programIds: ["software-engineer"], schedules: ["full_time"], batches: ["Batch 2"] }, options), "Batch 2 · Full-time · Software Engineer Intern");
  // Both schedules are the same as none; several roles or batches read as "or".
  assert.equal(slackAudienceText({ programIds: ["software-engineer", "business-development"], schedules: ["full_time", "part_time"], batches: [] }, options), "Software Engineer Intern or Business Development Intern");
  assert.equal(slackAudienceText({ batches: ["Batch 1", "Batch 2", "Batch 3"] }, options), "Batch 1, Batch 2 or Batch 3");
  // A role that no longer exists still shows, by its ID; schedules have names without options too.
  assert.equal(slackAudienceText({ programIds: ["old-role"], schedules: ["part_time"] }), "Part-time · old-role");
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
    "Synced with Slack: 14 members in the workspace. Channels and groups: 3 added, 1 taken out, 1 failed, 2 additions waiting for the next sync.",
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

test("Sync now's message mentions automatic invite emails", () => {
  assert.equal(slackSyncText({ members: 14, linked: 0, access: null, invited: 0 }), "Synced with Slack: 14 members in the workspace.");
  assert.equal(slackSyncText({ members: 14, linked: 0, access: null, invited: 3 }), "Synced with Slack: 14 members in the workspace. Emailing the invite link to 3 interns who aren’t in Slack yet.");
  assert.equal(slackSyncText({ members: 14, invited: 1 }), "Synced with Slack: 14 members in the workspace. Emailing the invite link to 1 intern who isn’t in Slack yet.");
});

test("invite links are recognised like the server does, and dates count in India time", () => {
  assert.equal(slackInviteLinkValid("https://join.slack.com/t/olentra/shared_invite/zt-2abc-DEF_ghi~1.2"), true);
  assert.equal(slackInviteLinkValid("  https://join.slack.com/t/olentra/shared_invite/zt-2abc/  "), true);
  for (const bad of ["http://join.slack.com/t/olentra/shared_invite/zt-1", "https://join.slack.com/t/olentra/invite/zt-1", "https://evil.example/t/olentra/shared_invite/zt-1", "https://join.slack.com.evil.example/t/a/shared_invite/zt-1", "javascript:alert(1)", "", null]) {
    assert.equal(slackInviteLinkValid(bad), false, String(bad));
  }
  // 20:00 UTC on 2 Dec is already 3 Dec in India.
  assert.equal(slackToday(Date.parse("2026-12-02T20:00:00Z")), "2026-12-03");
  assert.equal(slackToday(Date.parse("2026-12-02T10:00:00Z")), "2026-12-02");
  assert.equal(slackAddDays("2026-12-03", 30), "2027-01-02");
  assert.equal(slackAddDays("2026-12-03", -3), "2026-11-30");
  assert.equal(slackAddDays("not a date", 30), "");
});

test("the invite link's state reads plainly, and says when invites can't be emailed", () => {
  assert.deepEqual(slackLinkStatus({ status: "valid", expiresOn: "2027-01-02", daysLeft: 30 }), { tone: "ok", label: "Working", day: "2 Jan 2027", text: "Works until 2 Jan 2027 (30 days left)." });
  assert.equal(slackLinkStatus({ status: "expiring", expiresOn: "2026-12-06", daysLeft: 3 }).label, "Stops in 3 days");
  assert.equal(slackLinkStatus({ status: "expiring", expiresOn: "2026-12-04", daysLeft: 1 }).label, "Last day tomorrow");
  assert.equal(slackLinkStatus({ status: "expiring", expiresOn: "2026-12-03", daysLeft: 0 }).label, "Last day today");
  assert.equal(slackLinkStatus({ status: "expiring", expiresOn: "2026-12-06", daysLeft: 3 }).tone, "warn");
  const expired = slackLinkStatus({ status: "expired", expiresOn: "2026-12-01", daysLeft: -2 });
  assert.equal(expired.tone, "danger");
  assert.match(expired.text, /^Stopped working after 1 Dec 2026\./);
  assert.equal(slackLinkStatus({ status: "missing", expiresOn: null, daysLeft: null }).label, "Not set");
  assert.equal(slackLinkStatus(undefined).tone, "off");

  assert.equal(slackInviteBlock(undefined), "");
  assert.equal(slackInviteBlock({ status: "valid", emailEnabled: true }), "");
  assert.equal(slackInviteBlock({ status: "expiring", emailEnabled: true }), "");
  assert.match(slackInviteBlock({ status: "missing", emailEnabled: true }), /Add the workspace invite link/);
  assert.match(slackInviteBlock({ status: "expired", emailEnabled: true }), /has expired/);
  assert.match(slackInviteBlock({ status: "valid", emailEnabled: false }), /can’t send email/);
});

test("invite rows: who can be emailed, what was sent, and who goes into the Slack paste box", () => {
  assert.equal(slackCanInvite({ status: "not_in_slack" }), true);
  assert.equal(slackCanInvite({ status: "invited" }), true);
  for (const status of ["in_slack", "deactivated", "should_deactivate"]) assert.equal(slackCanInvite({ status }), false, status);
  assert.equal(slackCanInvite(null), false);

  const sentAt = "2026-12-02T06:30:00Z";
  assert.equal(slackInviteText({ sentAt, count: 1, auto: false }), "Emailed 2 Dec");
  assert.equal(slackInviteText({ sentAt, count: 2, auto: true }), "Emailed 2 Dec · 2× · automatic");
  assert.equal(slackInviteText({ sentAt: null, count: 0, auto: false }), "Emailed");
  assert.equal(slackInviteText(null), "");

  const rows = slackInviteeRows([
    { name: "Zara", email: "zara@example.com", status: "not_in_slack" },
    { name: "Asha", email: "asha@example.com", status: "invited" },
    { name: "Asha again", email: "asha@example.com", status: "not_in_slack" },
    { name: "Bala", email: "bala@example.com", status: "in_slack" },
    { name: "No email", email: "", status: "not_in_slack" },
  ]);
  assert.deepEqual(rows.map((row) => row.email), ["asha@example.com", "zara@example.com"]);
});

test("the invite toast counts what goes out and says plainly who was skipped", () => {
  assert.equal(slackInviteResultText({ queued: 3, skipped: [] }), "Emailing the Slack invite to 3 interns.");
  assert.equal(slackInviteResultText({ queued: 1, skipped: [] }), "Emailing the Slack invite to 1 intern.");
  assert.equal(
    slackInviteResultText({ queued: 2, skipped: [{ applicationId: "a", reason: "in_slack" }, { applicationId: "b", reason: "just_sent" }, { applicationId: "c", reason: "in_slack" }] }),
    "Emailing the Slack invite to 2 interns. Skipped 3: 2 already in Slack, 1 sent one in the last 10 minutes.",
  );
  assert.equal(slackInviteResultText({ queued: 0, skipped: [{ applicationId: "a", reason: "not_interning" }] }), "No Slack invites were sent. Skipped 1: 1 no longer interning.");
  assert.equal(slackInviteResultText({ queued: 0, skipped: [{ applicationId: "a", reason: "no_email" }, { applicationId: "b", reason: "not_found" }, { applicationId: "c", reason: "new_reason" }] }), "No Slack invites were sent. Skipped 3: 1 with no email address, 1 not found, 1 couldn’t be invited.");
  assert.equal(slackInviteResultText(null), "No Slack invites were sent.");
});

test("the intern's portal shows only safe Slack links from their own snapshot", () => {
  assert.equal(slackPortalView(undefined), null);
  assert.equal(slackPortalView({ enabled: false }), null);
  assert.equal(slackPortalView({ enabled: true, status: "none" }), null);
  const link = "https://join.slack.com/t/olentra/shared_invite/zt-2abc";
  assert.deepEqual(slackPortalView({ enabled: true, status: "not_in_slack", workspaceUrl: "https://olentra.slack.com/", inviteUrl: link, expiresOn: "2027-01-02" }), { kind: "join", inviteUrl: link, expiresOn: "2027-01-02", expiresText: "2 Jan 2027" });
  assert.deepEqual(slackPortalView({ enabled: true, status: "not_in_slack", workspaceUrl: null, inviteUrl: null, expiresOn: null }), { kind: "waiting" });
  // Anything but a Slack invite link is never offered as one.
  assert.deepEqual(slackPortalView({ enabled: true, status: "not_in_slack", inviteUrl: "javascript:alert(1)", expiresOn: "2027-01-02" }), { kind: "waiting" });
  assert.equal(slackPortalView({ enabled: true, status: "not_in_slack", inviteUrl: link, expiresOn: "soon" }).expiresOn, null);

  const member = slackPortalView({
    enabled: true, status: "in_slack", workspaceUrl: "https://olentra.slack.com/", name: "Asha Rao",
    channels: [
      { name: "#interns", url: "https://olentra.slack.com/archives/C07INTERNS" },
      { name: "#elsewhere", url: "https://evil.example/archives/C1" },
      { name: "#no-link", url: null },
      { name: "", url: "https://olentra.slack.com/archives/C2" },
    ],
  });
  assert.equal(member.kind, "member");
  assert.equal(member.name, "Asha Rao");
  assert.equal(member.workspaceUrl, "https://olentra.slack.com/");
  assert.deepEqual(member.channels, [
    { name: "#interns", url: "https://olentra.slack.com/archives/C07INTERNS" },
    { name: "#elsewhere", url: null },
    { name: "#no-link", url: null },
  ]);
  const noWorkspace = slackPortalView({ enabled: true, status: "in_slack", workspaceUrl: "javascript:alert(1)", name: "Asha", channels: [{ name: "#interns", url: "https://olentra.slack.com/archives/C1" }] });
  assert.equal(noWorkspace.workspaceUrl, null);
  assert.equal(noWorkspace.channels[0].url, null);
});

test("finished interns kept on purpose have their own status, and only active Slack accounts can be messaged", () => {
  assert.equal(SLACK_STATUS_LABELS.kept, "Kept in Slack on purpose");
  const account = { id: "U1", deactivated: false };
  for (const status of ["in_slack", "kept", "should_deactivate"]) assert.equal(slackCanMessage({ status, slack: account }), true, status);
  assert.equal(slackCanMessage({ status: "deactivated", slack: { id: "U1", deactivated: true } }), false);
  assert.equal(slackCanMessage({ status: "in_slack", slack: { id: "U1", deactivated: true } }), false);
  assert.equal(slackCanMessage({ status: "not_in_slack", slack: null }), false);
  assert.equal(slackCanMessage({ status: "invited", slack: null }), false);
});

test("Sync now's message separates waiting additions and removals, and counts messages", () => {
  assert.equal(
    slackSyncText({ members: 14, access: { added: 0, removed: 20, errors: 0, waiting: 0, removalsWaiting: 14, paused: 0 } }),
    "Synced with Slack: 14 members in the workspace. Channels and groups: 20 taken out, 14 removals waiting for the next sync.",
  );
  assert.equal(
    slackSyncText({ members: 3, access: null, messages: { sent: 12, failed: 1, welcomed: 2, farewells: 1 } }),
    "Synced with Slack: 3 members in the workspace. Messages: 12 sent, 1 failed, 2 welcomes sent, 1 farewell sent.",
  );
  assert.equal(slackSyncText({ members: 3, messages: { sent: 0, failed: 0, welcomed: 0, farewells: 0 } }), "Synced with Slack: 3 members in the workspace.");
});

test("message texts are checked like the server checks them, and filled the same way", () => {
  assert.equal(slackMessageProblem(""), "Write the message.");
  assert.equal(slackMessageProblem("   ", { label: "welcome message" }), "Write the welcome message.");
  assert.equal(slackMessageProblem("a".repeat(3001)), "Keep the message under 3,000 characters.");
  assert.equal(slackMessageProblem("a".repeat(3000)), "");
  assert.equal(slackMessageProblem("Hi {name}"), "{name} isn’t available. Use {firstName}, {fullName} or {channels}.");
  assert.equal(slackMessageProblem("Hi {firstName}, see {channels}"), "");
  assert.match(slackMessageProblem("Hi {firstName}", { channel: true }), /only work in messages to people/);
  assert.equal(slackMessageProblem("Stand-up moves to 11", { channel: true }), "");
  assert.deepEqual(slackUnknownPlaceholders("{a} {firstName} {a} {b}"), ["a", "b"]);

  assert.equal(slackFillMessage("Hi {firstName} ({fullName}): {channels}", { name: "Asha Rao", channels: ["#interns", "#help-desk"] }), "Hi Asha (Asha Rao): #interns, #help-desk");
  assert.equal(slackFillMessage("Hi {firstName}, see {channels}", { name: "", channels: [] }), "Hi there, see your team’s channels");
  assert.equal(slackFillMessage("Hi {other}", { name: "Asha" }), "Hi {other}");
});

test("messages read plainly: counts, overall state, the send toast and skip reasons", () => {
  const dm = { kind: "dm", status: "done", counts: { sent: 12, failed: 1, pending: 0, skipped: 2 } };
  assert.equal(slackMessageCountsText(dm), "12 sent · 1 failed · 2 skipped");
  assert.deepEqual(slackMessageState(dm), { tone: "warn", label: "Some failed" });
  assert.deepEqual(slackMessageState({ kind: "dm", status: "done", counts: { sent: 0, failed: 3 } }), { tone: "danger", label: "Failed" });
  assert.deepEqual(slackMessageState({ kind: "dm", status: "done", counts: { sent: 3 } }), { tone: "ok", label: "Sent" });
  assert.deepEqual(slackMessageState({ kind: "dm", status: "sending", counts: { sent: 1, pending: 2 } }), { tone: "waiting", label: "Sending" });
  assert.equal(slackMessageCountsText({ kind: "dm", status: "sending", counts: { sent: 1, failed: 0, pending: 2, skipped: 0 } }), "1 sent · 2 waiting");
  assert.equal(slackMessageCountsText({ kind: "channel", status: "sending", counts: {} }), "Posting…");
  assert.equal(slackMessageCountsText({ kind: "channel", status: "done", counts: { sent: 1 } }), "Posted");
  assert.equal(slackMessageCountsText({ kind: "channel", status: "done", error: "not_in_channel", counts: { failed: 1 } }), "Couldn’t post");
  assert.deepEqual(slackMessageState({ kind: "channel", status: "done", error: "x", counts: { failed: 1 } }), { tone: "danger", label: "Failed" });

  assert.equal(slackMessageSentText({ kind: "dm", counts: { sent: 0, failed: 0, pending: 3, skipped: 0 } }), "Sending to 3 people in Slack within a few seconds.");
  assert.equal(slackMessageSentText({ kind: "dm", counts: { pending: 1, skipped: 2 } }), "Sending to 1 person in Slack within a few seconds. Skipped 2 people who aren’t in Slack or came up twice.");
  assert.equal(slackMessageSentText({ kind: "channel", channel: "#interns" }), "Posting in #interns within a few seconds.");
  for (const reason of ["not_found", "not_in_slack", "duplicate"]) assert.ok(SLACK_RECIPIENT_REASONS[reason], reason);
});

test("unlinking says what the next sync takes back", () => {
  assert.equal(slackUnlinkText({ unlinked: true, removals: 0 }, { name: "Asha Rao", account: "asha" }), "Unlinked Asha Rao from the Slack account asha.");
  assert.equal(slackUnlinkText({ unlinked: true, removals: 3 }, { name: "Asha Rao", account: "asha" }), "Unlinked Asha Rao from the Slack account asha. The next sync takes that account out of the 3 channels and groups the portal added.");
  assert.equal(slackUnlinkText({ removals: 1 }, { name: "Asha", account: "asha" }), "Unlinked Asha from the Slack account asha. The next sync takes that account out of the 1 channel or group the portal added.");
});
