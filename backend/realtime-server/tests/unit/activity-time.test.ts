import { expect, test } from "bun:test";
import { addDays, dayRange, daysBetween, isDayKey, istDay, istDayStart, splitByIstDay } from "../../src/modules/activity/activity-time";
import { normalizePortalPath, portalPage } from "../../src/modules/activity/activity-labels";

test("days are IST calendar days: 18:30 UTC is midnight in India", () => {
  expect(istDay(Date.parse("2026-12-01T18:29:59.999Z"))).toBe("2026-12-01");
  expect(istDay(Date.parse("2026-12-01T18:30:00.000Z"))).toBe("2026-12-02");
  expect(new Date(istDayStart("2026-12-02")).toISOString()).toBe("2026-12-01T18:30:00.000Z");
  expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  expect(daysBetween("2026-11-29", "2026-12-02")).toBe(3);
  expect(dayRange("2026-11-30", "2026-12-02")).toEqual(["2026-11-30", "2026-12-01", "2026-12-02"]);
});

test("only real calendar days are accepted as day keys", () => {
  expect(isDayKey("2026-12-02")).toBe(true);
  for (const value of ["2026-02-30", "2026-13-01", "02-12-2026", "2026-12-2", "", null, 20261202]) expect(isDayKey(value)).toBe(false);
});

test("time spanning IST midnight is split between the two days", () => {
  // 23:50 to 00:10 IST.
  const from = Date.parse("2026-12-01T18:20:00Z"), to = Date.parse("2026-12-01T18:40:00Z");
  expect(splitByIstDay(from, to)).toEqual([{ day: "2026-12-01", ms: 600_000 }, { day: "2026-12-02", ms: 600_000 }]);
  expect(splitByIstDay(to, to)).toEqual([]);
  // Two midnights.
  expect(splitByIstDay(Date.parse("2026-12-01T18:00:00Z"), Date.parse("2026-12-03T19:00:00Z")).map(part => part.day)).toEqual(["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
});

test("only portal pages are recorded, without their query or fragment", () => {
  expect(normalizePortalPath("/intern/portal")).toBe("/intern/portal");
  expect(normalizePortalPath("/intern/portal/projects/P-1?tab=tasks#t2")).toBe("/intern/portal/projects/P-1");
  expect(normalizePortalPath("/intern/portal/handbook/")).toBe("/intern/portal/handbook");
  for (const path of ["/intern/dashboard", "https://example.com/intern/portal", "/intern/portal/../dashboard", "/intern/portalx", `/intern/portal/${"a".repeat(250)}`, 42, null, "/intern/portal/a/b/c/d"]) {
    expect(normalizePortalPath(path)).toBeNull();
  }
});

test("pages read as the portal names them; projects are named only when they are the intern's", () => {
  expect(portalPage("/intern/portal").label).toBe("Dashboard");
  expect(portalPage("/intern/portal/assignment").label).toBe("Day-1 Assignment");
  expect(portalPage("/intern/portal/somewhere-new").label).toBe("Portal");
  expect(portalPage("/intern/portal/projects/P-1", { "P-1": "Orchestrator" })).toEqual({ path: "/intern/portal/projects/P-1", label: "Project · Orchestrator", projectId: "P-1" });
  expect(portalPage("/intern/portal/projects/P-9", { "P-1": "Orchestrator" }).label).toBe("A project");
  expect(portalPage("/intern/portal/projects/toString", {}).label).toBe("A project");
});
