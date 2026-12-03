import { expect, test } from "bun:test";
import { backgroundJobsEnabled, siteOriginProblem } from "../../src/config/env";
import { runLeasedJob } from "../../src/modules/outbox/outbox";

test("background jobs run on production servers only, unless explicitly switched", () => {
  expect(backgroundJobsEnabled({ NODE_ENV: "production" } as any)).toBe(true);
  expect(backgroundJobsEnabled({} as any)).toBe(false);
  expect(backgroundJobsEnabled({ NODE_ENV: "development" } as any)).toBe(false);
  expect(backgroundJobsEnabled({ REALTIME_BACKGROUND_JOBS: "on" } as any)).toBe(true);
  expect(backgroundJobsEnabled({ NODE_ENV: "production", REALTIME_BACKGROUND_JOBS: "off" } as any)).toBe(false);
  expect(backgroundJobsEnabled({ NODE_ENV: "production", REALTIME_BACKGROUND_JOBS: "maybe" } as any)).toBe(true);
});

test("a production server reports a localhost site origin", () => {
  expect(siteOriginProblem("http://localhost:3000", { NODE_ENV: "production" } as any)).toContain("only work on this machine");
  expect(siteOriginProblem("http://127.0.0.1:3000", { NODE_ENV: "production" } as any)).not.toBeNull();
  expect(siteOriginProblem("https://www.olentratechnologies.com", { NODE_ENV: "production" } as any)).toBeNull();
  expect(siteOriginProblem("http://localhost:3000", {} as any)).toBeNull();
  expect(siteOriginProblem("not a url", { NODE_ENV: "production" } as any)).toContain("not a valid URL");
});

/** The job_leases calls runLeasedJob makes: claim (upsert, duplicate key when held) and hand back. */
function fakeLeases() {
  const rows = new Map<string, { _id: string; until: Date; owner: string }>();
  const updateOne = async (filter: any, update: any, options: any = {}) => {
    const row = rows.get(filter._id);
    const matches = Boolean(row) && (filter.owner !== undefined
      ? row!.owner === filter.owner
      : filter.$or.some((condition: any) => condition.owner !== undefined ? row!.owner === condition.owner : row!.until < condition.until.$lt));
    if (matches) { Object.assign(row!, update.$set); return { matchedCount: 1 }; }
    if (!options.upsert) return { matchedCount: 0 };
    if (row) throw Object.assign(new Error("E11000 duplicate key"), { code: 11000 });
    rows.set(filter._id, { _id: filter._id, ...update.$set });
    return { upsertedCount: 1 };
  };
  return { rows, collection: { updateOne } as any };
}
const settle = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms));

test("a stopped job hands its lease back, so the next process runs it straight away", async () => {
  const leases = fakeLeases(), clock = () => Date.parse("2026-12-03T06:10:00Z"), errors: unknown[] = [];
  const runs: string[] = [];
  const job = (label: string) => runLeasedJob(leases.collection, "github-access", 120_000, async () => { runs.push(label); }, error => errors.push(error), clock);
  const stopOld = job("old");
  await settle();
  expect(runs).toEqual(["old"]);
  // A second process can't run it while the first holds the lease.
  const stopOther = job("other");
  await settle();
  expect(runs).toEqual(["old"]);
  await stopOther();
  // The first process shuts down: the lease is handed back and a new process runs at once.
  await stopOld();
  expect(leases.rows.get("github-access")!.until.getTime()).toBe(0);
  const stopNew = job("new");
  await settle();
  expect(runs).toEqual(["old", "new"]);
  await stopNew();
  expect(errors).toEqual([]);
});

test("stopping waits for a run in progress, and a run that doesn't finish keeps its lease", async () => {
  const leases = fakeLeases(), clock = () => Date.parse("2026-12-03T06:10:00Z");
  let finish!: () => void;
  const stop = runLeasedJob(leases.collection, "quidlo-sync", 600_000, () => new Promise<void>(resolve => { finish = resolve; }), () => {}, clock, 50);
  await settle();
  // Still running after the wait: the lease stays, so no other instance starts the same work meanwhile.
  await stop();
  expect(leases.rows.get("quidlo-sync")!.until.getTime()).toBeGreaterThan(clock());
  finish();

  const quick = fakeLeases();
  let done = false;
  const stopQuick = runLeasedJob(quick.collection, "reminders", 600_000, async () => { await settle(20); done = true; }, () => {}, clock, 1000);
  await settle();
  // Finishes within the wait: the run completes first, then the lease is handed back.
  await stopQuick();
  expect(done).toBe(true);
  expect(quick.rows.get("reminders")!.until.getTime()).toBe(0);
});

test("a stopped job never hands back a lease another process holds", async () => {
  const leases = fakeLeases(), clock = () => Date.parse("2026-12-03T06:10:00Z");
  leases.rows.set("email-outbox", { _id: "email-outbox", until: new Date(clock() + 60_000), owner: "someone-else" });
  const stop = runLeasedJob(leases.collection, "email-outbox", 2000, async () => {}, () => {}, clock);
  await settle();
  await stop();
  expect(leases.rows.get("email-outbox")).toMatchObject({ owner: "someone-else", until: new Date(clock() + 60_000) });
});
