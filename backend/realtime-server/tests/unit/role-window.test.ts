import { describe, expect, test } from "bun:test";
import { nextWindowChange, parseWindowPatch, resolveRoleWindow, storedWindow } from "../../src/modules/programs/window";

const now = Date.parse("2026-12-05T06:00:00Z");
const at = (offsetHours: number) => new Date(now + offsetHours * 3600_000).toISOString();
const on = { programEnabled: true, applicationDeadline: null };
const role = (window?: any, extra: any = {}) => ({ _id: "seo", status: "published", enabled: true, ...extra, ...(window ? { window } : {}) });

describe("track window phase", () => {
  test("a track without its own window follows the program deadline, as before", () => {
    expect(resolveRoleWindow(role(), { programEnabled: true, applicationDeadline: at(24) }, now)).toMatchObject({ mode: "inherit", phase: "open", closesAt: at(24), nextChangeAt: at(24) });
    expect(resolveRoleWindow(role(), { programEnabled: true, applicationDeadline: at(-1) }, now).phase).toBe("closed");
    expect(resolveRoleWindow(role(), on, now)).toMatchObject({ phase: "open", closesAt: null, nextChangeAt: null });
  });
  test("a custom window ignores the program deadline", () => {
    const w = resolveRoleWindow(role({ mode: "custom", opensAt: null, closesAt: at(48) }), { programEnabled: true, applicationDeadline: at(-100) }, now);
    expect(w).toMatchObject({ mode: "custom", phase: "open", closesAt: at(48) });
  });
  test("upcoming before its opening time, then open, then closed", () => {
    const r = role({ mode: "custom", opensAt: at(2), closesAt: at(10) });
    expect(resolveRoleWindow(r, on, now)).toMatchObject({ phase: "upcoming", nextChangeAt: at(2) });
    expect(resolveRoleWindow(r, on, now + 3 * 3600_000)).toMatchObject({ phase: "open", nextChangeAt: at(10) });
    expect(resolveRoleWindow(r, on, now + 10 * 3600_000)).toMatchObject({ phase: "closed", nextChangeAt: null });
  });
  test("off when the track, the program or the role's publication says so", () => {
    const r = { mode: "custom", opensAt: null, closesAt: at(10) };
    expect(resolveRoleWindow(role(r, { enabled: false }), on, now).phase).toBe("off");
    expect(resolveRoleWindow(role(r), { programEnabled: false }, now).phase).toBe("off");
    expect(resolveRoleWindow(role(r, { status: "draft" }), on, now).phase).toBe("off");
    expect(resolveRoleWindow(role(r, { status: "archived" }), on, now).phase).toBe("off");
  });
  test("shows a track's extension only while it sets the deadline", () => {
    const extension = { amount: 2, unit: "days", previousDeadline: at(-1), deadline: at(47), reopened: true, extendedOn: at(-1), extendedBy: "ACC1" };
    const shown = resolveRoleWindow(role({ mode: "custom", closesAt: at(47), extension }), on, now).extension;
    expect(shown).toMatchObject({ amount: 2, unit: "days", deadline: at(47), reopened: true });
    expect((shown as any).extendedBy).toBeUndefined();
    expect(resolveRoleWindow(role({ mode: "custom", closesAt: at(60), extension }), on, now).extension).toBeNull();
  });
  test("the earliest automatic change across tracks", () => {
    expect(nextWindowChange([{ nextChangeAt: at(5) }, { nextChangeAt: null }, { nextChangeAt: at(2) }])).toBe(Date.parse(at(2)));
    expect(nextWindowChange([{ nextChangeAt: null }])).toBeNull();
  });
  test("reads unknown stored values as following the program", () => {
    expect(storedWindow({ window: { mode: "weird" } }).mode).toBe("inherit");
    expect(storedWindow({ window: { mode: "custom", closesAt: "nope" } })).toMatchObject({ mode: "custom", closesAt: null });
  });
});

describe("track window changes", () => {
  const inherit = storedWindow({});
  test("back to the program window clears the track's own times", () => {
    expect(parseWindowPatch({ mode: "inherit" }, storedWindow(role({ mode: "custom", closesAt: at(5) })), now)).toEqual({ mode: "inherit", opensAt: null, closesAt: null, extension: null });
  });
  test("a past opening time means open now", () => {
    expect(parseWindowPatch({ mode: "custom", opensAt: at(-5), closesAt: at(5) }, inherit, now)).toMatchObject({ opensAt: null, closesAt: at(5) });
  });
  test("checks the deadline is future, after the opening and within two years", () => {
    expect(() => parseWindowPatch({ mode: "custom", closesAt: at(-1) }, inherit, now)).toThrow("in the future");
    expect(() => parseWindowPatch({ mode: "custom", opensAt: at(10), closesAt: at(5) }, inherit, now)).toThrow("after the opening time");
    expect(() => parseWindowPatch({ mode: "custom", closesAt: "2030-01-01T00:00:00Z" }, inherit, now)).toThrow("two years");
    expect(() => parseWindowPatch({ mode: "custom", closesAt: "soon" }, inherit, now)).toThrow("valid application deadline");
    expect(() => parseWindowPatch({ mode: "later" } as any, inherit, now)).toThrow();
  });
  test("keeps a passed deadline that isn't being changed", () => {
    const current = storedWindow(role({ mode: "custom", closesAt: at(-3) }));
    expect(parseWindowPatch({ mode: "custom", closesAt: at(-3) }, current, now).closesAt).toBe(at(-3));
  });
  test("a moved deadline drops the old extension", () => {
    const current = storedWindow(role({ mode: "custom", closesAt: at(5), extension: { deadline: at(5) } }));
    expect(parseWindowPatch({ mode: "custom", closesAt: at(5) }, current, now).extension).toEqual({ deadline: at(5) });
    expect(parseWindowPatch({ mode: "custom", closesAt: at(9) }, current, now).extension).toBeNull();
  });
});
