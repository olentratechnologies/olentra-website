import type { ParamSpec, RecordKind, TestRule, ValueRule } from "../read-table";

/**
 * A lookup without a tool of its own: the assistant finds it with find_portal_actions and runs it
 * with look_up_more, both by its name in more-lookups.ts. Adding one needs no new version of the MCP
 * server.
 *
 * It goes through every step of the staff API (staff-api.ts): the person's own role, the Test-mode
 * wall, the never-fields. On top of that nothing leaves but the fields `keep` names, so a field a
 * module adds later stays in until someone decides about it here. Before adding one, read the
 * handler end to end: it must change nothing for the params listed. Looking at live activity is itself
 * written to the staff log, as it is in the dashboard. The few that ask GitHub or Slack say so.
 *
 * Never kept: account, file and image ids, IP addresses, phone and location, meeting, invite, host
 * and sign-in links, resume text, keys and secrets. An id the assistant needs for a change (a
 * project, an invite) is kept, and named in the description.
 */
export type MoreLookup = {
  method: string; page: string; title: string; description: string; words?: string;
  /** What the assistant may send. Named as the portal names them. */
  params?: Readonly<Record<string, ParamSpec>>; required?: readonly string[];
  /** Always sent with it, and never by the assistant. */
  fixed?: Readonly<Record<string, string | number | boolean>>;
  /** `force`: the handler filters by mode. `refuse`: it has no view limited to test accounts. */
  test: TestRule; testParams?: Readonly<Record<string, { kind: "person" } | { kind: "record"; record: RecordKind }>>;
  /** Dotted paths; "*" is every item of a list, or every value of a map. A path ends at a text, a number, a switch, or a list of those. */
  keep: readonly string[];
  dropByValue?: readonly ValueRule[];
  /** Taken out for a Test-mode chat: parts the handler doesn't filter by mode. */
  dropForTest?: readonly string[];
};
export const FORCE: TestRule = { kind: "force" }, CONTENT: TestRule = { kind: "content" }, REFUSE: TestRule = { kind: "refuse" };
export const testPerson = (param: string): TestRule => ({ kind: "person", param });
export const testRecord = (param: string, record: RecordKind): TestRule => ({ kind: "record", param, record });
/** The same place for several fields: under("items.*", "id", "name"). */
export const under = (place: string, ...names: string[]) => names.map(name => `${place}.${name}`);
