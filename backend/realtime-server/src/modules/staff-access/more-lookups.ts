import type { MoreLookup } from "./lookups/define";
import { APPLICATION_LOOKUPS } from "./lookups/applications";
import { INTERN_LOOKUPS } from "./lookups/interns";
import { OFFER_LOOKUPS } from "./lookups/offers";
import { CONTENT_LOOKUPS } from "./lookups/content";
import { CONNECTED_LOOKUPS } from "./lookups/connected";
import { SENSITIVE_LOOKUPS } from "./lookups/sensitive";

export type { MoreLookup } from "./lookups/define";
/** Every further lookup by name (lookups/define.ts says what one is). Pinned by tests/unit/staff-write-table.test.ts. */
export const MORE_LOOKUPS: Readonly<Record<string, MoreLookup>> = Object.freeze({
  ...APPLICATION_LOOKUPS, ...INTERN_LOOKUPS, ...OFFER_LOOKUPS, ...CONTENT_LOOKUPS, ...CONNECTED_LOOKUPS, ...SENSITIVE_LOOKUPS,
});
