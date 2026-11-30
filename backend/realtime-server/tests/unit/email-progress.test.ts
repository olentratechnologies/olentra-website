import { expect, test } from "bun:test";
import { emailProgress } from "../../src/modules/outbox/email-progress";
import { createMemoryDb } from "./memory-mongo";

const now = Date.parse("2026-11-30T10:00:00Z");
const ago = (s: number) => new Date(now - s * 1000);
const row = (id: string, s: number, extra: Record<string, any>) => ({ _id: id, type: "applicantStatus", payload: { status: "offer-extended" }, status: "pending", attempts: 0, nextAttemptAt: ago(s), createdAt: ago(s), ...extra });

function setup(rows: any[]) {
  const store = createMemoryDb();
  store.seed("outbox", rows);
  return store.collection("outbox") as any;
}

test("idle when nothing staff sent is waiting", async () => {
  const rows = setup([row("old", 600, { status: "sent" }), row("link", 5, { type: "magicLink", payload: {} })]);
  expect(await emailProgress(rows, {}, { includeErrors: true }, now)).toMatchObject({ active: false, since: null, total: 0 });
});

test("a run starts at the oldest waiting email and counts everything since", async () => {
  const rows = setup([
    row("before", 900, { status: "sent" }),
    row("a", 60, { status: "sent" }),
    row("b", 60, { status: "failed", lastError: "Mailbox unavailable" }),
    row("c", 60, {}),
    row("d", 50, { attempts: 2, lastError: "SMTP timeout", nextAttemptAt: new Date(now + 40_000) }),
    row("e", 40, { payload: { status: "onboarding-reminder" }, status: "superseded" }),
    row("link", 30, { type: "magicLink", payload: {} }),
  ]);
  const progress = await emailProgress(rows, {}, { includeErrors: true }, now);
  expect(progress).toMatchObject({ active: true, since: ago(60).toISOString(), total: 5, sent: 1, failed: 1, queued: 1, retrying: 1, skipped: 1, nextRetryAt: new Date(now + 40_000).toISOString() });
  expect(progress.groups).toEqual([{ label: "Extended offer", total: 4, done: 2, failed: 1 }, { label: "Onboarding reminder", total: 1, done: 1, failed: 0 }]);
  expect(progress.errors.sort()).toEqual(["Mailbox unavailable", "SMTP timeout"]);
  // Staff who aren't admins don't see error text, which can name a recipient.
  expect((await emailProgress(rows, {}, { includeErrors: false }, now)).errors).toEqual([]);
});

test("following a finished run reports it complete", async () => {
  const rows = setup([row("a", 30, { status: "sent" }), row("b", 20, { status: "sent" })]);
  const progress = await emailProgress(rows, { since: ago(30).toISOString() }, { includeErrors: true }, now);
  expect(progress).toMatchObject({ active: false, total: 2, sent: 2, since: ago(30).toISOString() });
});
