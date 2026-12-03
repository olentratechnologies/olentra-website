"use client";

import { useEffect, useState } from "react";
import { Eye, EyeOff, Link2 } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery, useInternSearch } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Avatar, Button, EmptyState, Panel, SearchBox, formatDate } from "./DashboardUI";
import { ScheduleBadge } from "./ScheduleSplit";
import SlackLinkDialog from "./SlackLinkDialog";
import { slackCanInvite, slackErrorText, slackMemberDetail as memberDetail, slackMemberName as memberName } from "@/lib/intern/slack-status.mjs";
import common from "./pages.module.css";
import styles from "./slack.module.css";

const SHOWS = [
  {
    id: "unknown",
    label: "Unknown",
    help: "Slack members who aren’t linked to an intern and aren’t staff. Usually an intern who joined Slack with a different email from the one on their application: link them to that intern. Ignore anyone who isn’t an intern, such as a guest from a client.",
    empty: ["Everyone is matched", "Every Slack member is linked to an intern, recognised as staff, or ignored."],
  },
  {
    id: "staff",
    label: "Staff",
    help: "Recognised as Olentra staff by their email, so they’re kept out of the intern lists. Nothing to do here.",
    empty: ["No staff found", "Nobody in Slack is recognised as staff yet."],
  },
  {
    id: "ignored",
    label: "Ignored",
    help: "Members you chose to ignore, such as guests. They don’t count as unmatched. Stop ignoring someone to list them under Unknown again.",
    empty: ["Nobody is ignored", "Members you ignore from the Unknown list show up here."],
  },
];
const NO_ROWS = [];

/** Slack members who aren't linked to any intern: link them, or ignore people who aren't interns. */
export default function SlackUnmatched({ enabled }) {
  const { commands, notify } = useDashboard();
  const [show, setShow] = useState("unknown");
  const [search, setSearch] = useState("");
  const term = useInternSearch(search).trim();
  const query = useInternQuery("slack.unmatched", { show, ...(term ? { search: term } : {}) });
  const items = query.data?.items || NO_ROWS;
  // Keep the last counts on the switch while another list loads.
  const [counts, setCounts] = useState(null);
  useEffect(() => { if (query.data?.counts) setCounts(query.data.counts); }, [query.data]);
  const [busy, setBusy] = useState(""); // the member being changed
  const [picking, setPicking] = useState(null); // the member to link with the intern search

  async function link(member, intern) {
    if (busy) return;
    setBusy(member.id);
    try {
      const result = await commands.linkSlackAccount(intern.applicationId, member.id);
      notify(result.ok ? `Linked ${intern.name || intern.email} to the Slack account ${memberName(member)}.` : slackErrorText(result, "Couldn’t link the Slack account."));
    } finally {
      setBusy("");
    }
  }

  /** From the dialog: resolves to an error message, or "" once linked. */
  async function linkChosen(member, option) {
    const result = await commands.linkSlackAccount(option.id, member.id);
    if (!result.ok) return slackErrorText(result, "Couldn’t link the Slack account.");
    setPicking(null);
    notify(`Linked ${option.label} to the Slack account ${memberName(member)}.`);
    return "";
  }

  async function ignore(member, ignored) {
    if (busy) return;
    setBusy(member.id);
    try {
      const result = await commands.ignoreSlackMember(member.id, ignored);
      if (!result.ok) { notify(slackErrorText(result, ignored ? "Couldn’t ignore them." : "Couldn’t stop ignoring them.")); return; }
      notify(ignored ? `Ignored ${memberName(member)}. They’re listed under Ignored now.` : `${memberName(member)} is listed under Unknown again.`);
    } finally {
      setBusy("");
    }
  }

  const current = SHOWS.find((item) => item.id === show);
  const [emptyTitle, emptyText] = !enabled && !items.length
    ? ["Nothing to show yet", "Slack members appear here once Slack is connected and synced."]
    : term ? ["No match", `No ${current.label.toLowerCase()} Slack member matches “${term}”.`] : current.empty;
  return (
    <>
      <Panel aria-busy={query.loading || query.refreshing}>
        <div className={common.toolbar}>
          <div className={styles.segmented} role="group" aria-label="Which Slack members">
            {SHOWS.map((item) => (
              <button key={item.id} type="button" aria-pressed={show === item.id} onClick={() => setShow(item.id)}>
                {item.label}{counts ? ` (${Number(counts[item.id] || 0).toLocaleString("en-US")})` : ""}
              </button>
            ))}
          </div>
          <SearchBox value={search} onChange={setSearch} placeholder="Search Slack name or email…" />
        </div>
        <p className={styles.hint}>{current.help}</p>
        <QueryStatus query={query} label="Slack members" />
        {query.data && !items.length ? (
          <EmptyState title={emptyTitle} description={emptyText} />
        ) : items.length > 0 && (
          <ul className={styles.members}>
            {items.map((member) => (
              <MemberRow key={member.id} member={member} show={show} canLink={enabled && !busy} locked={Boolean(busy)} working={busy === member.id} onLink={link} onPick={setPicking} onIgnore={ignore} />
            ))}
          </ul>
        )}
        {query.data?.total > items.length && <p className={styles.footNote}>Showing the first {items.length} of {query.data.total}. Search to narrow it down.</p>}
      </Panel>
      {picking && (
        <SlackLinkDialog
          title={`Link ${memberName(picking)} to an intern`}
          description={`Pick the intern this Slack member is${picking.email ? ` (their Slack email is ${picking.email})` : ""}. Only interns who aren’t in Slack yet are listed.`}
          placeholder="Search name, email, role or application ID…"
          noun="interns"
          empty="Every intern who should be in Slack already has a Slack account linked."
          method="slack.list"
          // Not in Slack yet, whether or not they were emailed the invite: the list filters one status at a time, so take a full page and keep those.
          params={(search) => ({ ...(search ? { search } : {}), pageSize: 100 })}
          options={(data) => (data.items || []).filter(slackCanInvite).map((intern) => ({
            id: intern.applicationId,
            label: intern.name || intern.email,
            detail: [intern.email, intern.program, intern.startOn ? `starts ${formatDate(intern.startOn)}` : ""].filter(Boolean).join(" · "),
            badges: <ScheduleBadge schedule={intern.scheduleId} />,
          }))}
          footnote={(data, list) => {
            const waiting = (data.counts?.statuses?.not_in_slack || 0) + (data.counts?.statuses?.invited || 0);
            return waiting > list.length ? `Showing ${list.length} of ${waiting}. Search to find someone else.` : "";
          }}
          enabled={enabled}
          onLink={(option) => linkChosen(picking, option)}
          onClose={() => setPicking(null)}
        />
      )}
    </>
  );
}

function MemberRow({ member, show, canLink, locked, working, onLink, onPick, onIgnore }) {
  const ignored = show === "ignored" || member.kind === "ignored";
  const staff = show === "staff" || member.kind === "staff";
  const suggestions = ignored ? [] : (member.suggestions || []).slice(0, 3);
  return (
    <li className={styles.member} aria-busy={working}>
      <div className={styles.who}>
        <Avatar person={{ name: member.realName || member.name }} size={34} />
        <span>
          <strong>{memberName(member)}{member.guest && <span className={common.badge}>Guest</span>}</strong>
          <small>{memberDetail(member)}</small>
        </span>
      </div>
      {suggestions.length > 0 && (
        <div className={styles.suggestions}>
          <span>Looks like</span>
          {suggestions.map((intern) => (
            <Button key={intern.applicationId} variant="secondary" onClick={() => void onLink(member, intern)} disabled={!canLink} title={[intern.email, intern.program].filter(Boolean).join(" · ")}>
              <Link2 size={14} /> Link to {intern.name || intern.email}
            </Button>
          ))}
        </div>
      )}
      <div className={styles.memberActions}>
        <Button variant="ghost" onClick={() => onPick(member)} disabled={!canLink}>Link to intern…</Button>
        {ignored
          ? <Button variant="ghost" onClick={() => void onIgnore(member, false)} disabled={locked}><Eye size={14} /> Stop ignoring</Button>
          : !staff && <Button variant="ghost" onClick={() => void onIgnore(member, true)} disabled={locked}><EyeOff size={14} /> Ignore</Button>}
      </div>
    </li>
  );
}
