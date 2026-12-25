/** What one area pins (tests/unit/staff-write-table.test.ts). Written by hand: copying it from the table would check nothing. */
export type Pins = {
  /** action: "level testRule repeat | portal commands | params (! = required)" */
  changes: Record<string, string>;
  /** The actions that run without a card, each with why that is safe: who sees it, how it is undone. */
  atOnce: [action: string, why: string][];
  /** lookup: "portal command testRule | params (! = required)" */
  lookups: Record<string, string>;
};
