import { CONTENT, FORCE, under, type MoreLookup } from "./define";

export const APPLICATION_LOOKUPS: Record<string, MoreLookup> = {
  // modules/communications/communications.service.ts:393
  batches: {
    method: "program.batchOverview", page: "Settings", title: "Batches and their history", words: "move intake cohort undo", test: FORCE,
    description: "Every batch with how many applicants and interns it has, which one takes new applications, each public assignment's recipients by batch, and every batch change with its moveId, for undoing a move. Admins only.",
    keep: ["current", "intake", "joining", "statuses.*", ...under("batches.*", "name", "applicants", "interns", "current", "joining"), ...under("assignments.*", "id", "title", "total"), "assignments.*.byBatch.*", ...under("roles.*", "id", "name"), ...under("history.*", "action", "at", "actorName", "undoable"), ...under("history.*.detail", "moveId", "from", "to", "applications", "interns", "name", "restored", "skipped"), "welcomes.*"],
    dropForTest: ["history"],
  },
  // app/command-dispatcher.ts (staff.reviewers). Their account ids stay in.
  reviewers: { method: "staff.reviewers", page: "Applications", title: "Staff who can review applications", description: "Names of the staff an application can be assigned to.", words: "assign team", test: CONTENT, keep: ["*.name"] },
  // modules/views/views.service.ts: the caller's own.
  saved_views: { method: "view.list", page: "Applications", title: "Your saved Applications views", description: "Your own saved filters, by name.", words: "filter search", test: CONTENT, keep: ["*.name", "*.filters.*"] },
};
