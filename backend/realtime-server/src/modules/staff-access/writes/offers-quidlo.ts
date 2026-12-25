import { DomainError } from "../../../shared/errors";
import { stillInterning } from "../../lifecycle/still-interning";
import { batchOf } from "../../programs/batches";
import { MAX_INVITES_PER_REQUEST, type QuidloStatus } from "../../quidlo/quidlo-invites";
import { invalid } from "../param-check";
import type { ChangeRule, PlanContext } from "../write-rules";
import { applicationId, applicationIds, applicationsFor, bool, names, oneOf, peopleOf, plural, refuse, str, testMode, text, who, type ApplicationRow } from "./helpers";
import { everyone, nameById, problems } from "./offers-shared";

/**
 * Changes to who is in Quidlo Timesheets. Handlers read end to end: quidlo.invite, .resend, .remove, .sync
 * and .list (modules/quidlo/quidlo-invites.ts). None of them remembers its request key, so none is ever
 * tried again by itself. quidlo.list isn't a lookup: with an old copy it calls Quidlo and saves the answer.
 */
const PAGE = "Quidlo";
const MOST = 100;
const CHECK = "This goes by the portal's last copy of Quidlo's list. If it looks wrong, use sync_quidlo first.";

/** Where each person stands, from the portal's saved copy of Quidlo's list. The same rules as `items` in quidlo-invites.ts, without its call to Quidlo. */
async function standing(ctx: PlanContext, rows: { id: string; email: string; row: Record<string, any> }[]) {
  const ids = rows.map(row => row.id);
  const [offers, interns, invites, state] = await Promise.all([
    ctx.collection("offers").find({ applicationId: { $in: ids }, status: { $in: ["Accepted", "Withdrawn"] } }).toArray(), ctx.collection("interns").find({ applicationId: { $in: ids } }).toArray(),
    ctx.collection("quidlo_invites").find({ _id: { $in: ids } }).toArray(), ctx.collection("quidlo_state").findOne({ _id: "users" }),
  ]);
  const by = (list: any[], key: string) => new Map<string, any>(list.map(item => [String(item[key]), item]));
  const offerBy = by(offers, "applicationId"), internBy = by(interns, "applicationId"), inviteBy = by(invites, "_id"), users = by(Array.isArray(state?.users) ? state.users : [], "email");
  return new Map(rows.map(row => {
    const intern = internBy.get(row.id), invite = inviteBy.get(row.id), user = users.get(row.email.toLowerCase()), active = stillInterning({ offer: offerBy.get(row.id), application: row.row, intern });
    const status: QuidloStatus | null = user ? (!active && !["owner", "admin"].includes(user.role) ? "should_remove" : user.status === "approved" ? "joined" : "invited")
      : !active ? (invite ? "removed" : null) : invite?.removedAt ? "removed" : invite?.invitedAt ? "invited" : invite?.lastError ? "error" : "not_invited";
    return [row.id, { status, active, user, batch: batchOf(row.row, intern), userId: user?.id ?? (invite?.invitedAt && !invite.removedAt ? invite.quidloUserId : null) }] as const;
  }));
}
const invitable = (one: { active: boolean; status: QuidloStatus | null }) => one.active && ["not_invited", "error", "removed"].includes(one.status ?? "");

export const QUIDLO_CHANGES: Record<string, ChangeRule> = {
  invite_to_quidlo: {
    page: PAGE, title: "Invite interns to Quidlo", level: "approve", test: "people", repeat: "never",
    description: "Quidlo emails its own invitation to its timesheets to the people named, or with everyone_not_invited to every intern who was never invited (one batch or schedule if given), up to 100. Only people who accepted an offer and are still interning. Quidlo is checked first, so nobody already there is invited twice.",
    words: "timesheet hours log access add workspace all",
    methods: ["quidlo.invite"],
    params: { application_ids: applicationIds, everyone_not_invited: bool("Instead of application_ids."), batch: text(120, "With everyone_not_invited: only this batch."), schedule: oneOf(["full_time", "part_time"], "With everyone_not_invited.") },
    async plan(input, ctx) {
      if (Boolean(input.application_ids) === (input.everyone_not_invited === true)) throw invalid("Give either \"application_ids\" or \"everyone_not_invited\": true.");
      if (input.application_ids && (input.batch || input.schedule)) throw invalid("\"batch\" and \"schedule\" go with \"everyone_not_invited\" only.");
      let rows: ApplicationRow[], more = 0, why = "";
      if (input.application_ids) {
        const all = await applicationsFor(ctx, input.application_ids), stands = await standing(ctx, all);
        rows = all.filter(row => invitable(stands.get(row.id)!));
        why = all.filter(row => !rows.includes(row)).map(row => `${row.name}: ${stands.get(row.id)!.active ? "already in Quidlo or invited" : "hasn't accepted an offer, or no longer interns"}.`).join(" ");
        if (!rows.length) refuse(`Nobody here can be invited. ${why} ${CHECK}`);
      } else {
        const ids = await ctx.collection("offers").distinct("applicationId", { status: "Accepted" });
        const found = await ctx.collection("applications").find({ _id: { $in: ids }, email: { $type: "string", $ne: "" }, test: ctx.scope === "test" ? true : { $ne: true }, ...(input.schedule ? { schedule: input.schedule } : {}) }).sort({ name: 1, _id: 1 }).toArray();
        const stands = await standing(ctx, found.map((row: any) => ({ id: String(row._id), email: str(row.email), row })));
        const due = found.map((row: any) => String(row._id)).filter((id: string) => stands.get(id)!.status === "not_invited" && (!input.batch || stands.get(id)!.batch === input.batch));
        if (!due.length) refuse(`Every intern there is already in Quidlo or was invited. ${CHECK}`);
        more = Math.max(0, due.length - MOST);
        rows = await applicationsFor(ctx, due.slice(0, MOST));
      }
      const people = peopleOf(rows), back = input.application_ids ? (await standing(ctx, rows).then(stands => rows.filter(row => stands.get(row.id)!.status === "removed"))) : [];
      return {
        params: { applicationIds: rows.map(row => row.id), ...testMode(ctx) }, people, detail: { names: nameById(rows) }, title: `Invite ${rows.length === 1 ? rows[0]!.name : plural(rows.length, "intern")} to Quidlo`,
        fields: [everyone(people), ...(input.everyone_not_invited ? [{ label: "Chosen", value: `Everyone not invited yet${[input.batch, input.schedule?.replace("_", "-")].filter(Boolean).map(part => `, ${part}`).join("")}` }] : []), { label: "Emails", value: `${plural(rows.length, "invitation")}, sent by Quidlo right away` }],
        note: [back.length ? `Removed from Quidlo before, and invited again: ${names(peopleOf(back))}.` : "", "Quidlo is checked first, and anyone who is already there is left out.", why ? `Left out: ${why}` : "", more ? `${more} more aren't invited yet. Ask again afterwards for them.` : ""].filter(Boolean).join(" "),
      };
    },
    async run(plan, ctx) {
      const ids: string[] = plan.params.applicationIds, total = { invited: 0, skipped: 0, failed: [] as { applicationId: string }[], stopped: "" };
      for (let start = 0; start < ids.length; start += MAX_INVITES_PER_REQUEST) {
        try {
          const part = await ctx.execute("quidlo.invite", { ...plan.params, applicationIds: ids.slice(start, start + MAX_INVITES_PER_REQUEST) }, `${ctx.key}-${start}`);
          total.invited += part.invited; total.skipped += part.skipped; total.failed.push(...part.failed);
        } catch (error) {
          // The first part is already out: say so, instead of calling the whole thing failed.
          if (!(error instanceof DomainError) || (!start && ids.length <= MAX_INVITES_PER_REQUEST)) throw error;
          total.stopped ||= error.message;
        }
      }
      if (!total.invited && !total.skipped && !total.failed.length && total.stopped) throw new DomainError("CONFLICT", total.stopped);
      return total;
    },
    outcome: (result, plan) => `Quidlo invited ${plural(result.invited, "person", "people")}.${result.skipped ? ` ${result.skipped} already had access or an invitation.` : ""}${problems(result.failed.map((row: any) => ({ id: row.applicationId, error: "Quidlo didn't accept this address." })), plan.detail?.names)}${result.stopped ? ` Part of it wasn't done: ${result.stopped}` : ""}`,
  },

  resend_quidlo_invitation: {
    page: PAGE, title: "Resend a Quidlo invitation", level: "approve", test: "people", repeat: "never",
    description: "Quidlo emails its invitation again to one person who was invited and hasn't joined yet.",
    words: "timesheet again pending invite",
    methods: ["quidlo.resend"], params: { application_id: applicationId }, required: ["application_id"],
    async plan(input, ctx) {
      const rows = await applicationsFor(ctx, [input.application_id]), one = (await standing(ctx, rows)).get(rows[0]!.id)!, people = peopleOf(rows);
      if (one.status !== "invited" || !one.userId) refuse(`${rows[0]!.name} ${one.status === "joined" ? "has already joined Quidlo" : "has no pending Quidlo invitation"}. ${CHECK}`);
      return { params: { applicationId: rows[0]!.id }, people, title: `Resend ${rows[0]!.name}'s Quidlo invitation`, fields: [who(people), { label: "Emails", value: "1 invitation, sent by Quidlo right away" }] };
    },
    outcome: () => "Quidlo sent the invitation again.",
  },

  remove_from_quidlo: {
    page: PAGE, title: "Remove someone from Quidlo", level: "approve", test: "people", repeat: "never",
    description: "Takes one person out of the Quidlo Timesheets workspace, or cancels their pending invitation. Quidlo keeps the hours they logged. They can be invited again later. Quidlo's own owners and admins can't be removed here.",
    words: "timesheet revoke access offboard delete",
    methods: ["quidlo.remove"], params: { application_id: applicationId }, required: ["application_id"],
    async plan(input, ctx) {
      const rows = await applicationsFor(ctx, [input.application_id]), one = (await standing(ctx, rows)).get(rows[0]!.id)!, people = peopleOf(rows);
      if (!one.user) refuse(`${rows[0]!.name} isn't in Quidlo. ${CHECK}`);
      if (["owner", "admin"].includes(one.user.role)) refuse(`${names(people)} runs the Quidlo workspace, and can only be removed inside Quidlo.`);
      return {
        params: { applicationId: rows[0]!.id }, people, title: `Remove ${rows[0]!.name} from Quidlo`,
        fields: [who(people), { label: "Now", value: one.user.status === "approved" ? "In the workspace" : "Invited, not joined yet" }, { label: "Becomes", value: "No access. Quidlo keeps their logged hours" }, { label: "Emails", value: "None from the portal" }],
        ...(one.active ? { note: "They are still interning, so they lose their timesheets while they work." } : {}),
      };
    },
    outcome: () => "They were removed from Quidlo.",
  },

  sync_quidlo: {
    page: PAGE, title: "Sync with Quidlo", level: "approve", test: "refuse", repeat: "never",
    description: "Reads Quidlo's list of people again and updates who joined, who is still invited and who was removed there. Then says how many interns are in each state. It invites and removes nobody.",
    words: "refresh update timesheet status who joined not invited list",
    methods: ["quidlo.sync", "quidlo.list"], params: {},
    async plan(_input, ctx) {
      const state = await ctx.collection("quidlo_state").findOne({ _id: "users" }, { projection: { syncedAt: 1 } });
      return { params: {}, title: "Sync with Quidlo", fields: [{ label: "Reads", value: "Everyone in the Quidlo workspace" }, { label: "Updates", value: "The portal's own record of who joined or was removed" }, { label: "Synced before", value: state?.syncedAt ? "Yes" : "Never" }, { label: "Emails", value: "None" }] };
    },
    async run(_plan, ctx) {
      const synced = await ctx.execute("quidlo.sync", {}, ctx.key), list = await ctx.execute("quidlo.list", { pageSize: 1 }, `${ctx.key}-list`);
      return { users: synced.users, statuses: list.counts.statuses };
    },
    outcome(result) {
      const label: Record<string, string> = { joined: "joined", invited: "invited", not_invited: "not invited yet", error: "with a failed invitation", should_remove: "to remove", removed: "removed" };
      const parts = Object.entries(label).filter(([status]) => result.statuses[status]).map(([status, words]) => `${result.statuses[status]} ${words}`);
      return `${plural(result.users ?? 0, "person", "people")} in the Quidlo workspace. Interns: ${parts.join(", ") || "none"}.`;
    },
  },
};
