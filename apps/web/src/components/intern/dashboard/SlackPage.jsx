"use client";

import { useCallback, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { CircleAlert, ExternalLink, RefreshCw, UserMinus } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Button, Modal, PageHeader, Tabs } from "./DashboardUI";
import SlackInterns from "./SlackInterns";
import SlackRules from "./SlackRules";
import SlackChannels from "./SlackChannels";
import SlackUnmatched from "./SlackUnmatched";
import SlackMessages from "./SlackMessages";
import SlackSetup from "./SlackSetup";
import { parseScheduleView } from "@/lib/intern/schedule-split.mjs";
import { slackErrorText, slackSyncText, slackSyncedText, slackWorkspaceUrl } from "@/lib/intern/slack-status.mjs";
import common from "./pages.module.css";
import quidlo from "./quidlo.module.css";
import styles from "./slack.module.css";

const TABS = ["interns", "rules", "channels", "unmatched", "messages", "setup"];

/**
 * Which interns are in the Olentra Slack workspace (and emailing the invite link to those who
 * aren't), which channels and @groups they get (access rules), the workspace's channels and groups,
 * Slack members nobody is linked to, messages from the Slack app, and the connection and invite
 * link. Admin only.
 */
export default function SlackPage() {
  const { account } = useDashboard();
  const isAdmin = account?.role === "company" && account?.staffRole === "admin";
  if (!isAdmin) return <div className={common.page}><PageHeader title="Slack" description="Only admins can manage Slack." /></div>;
  return <SlackWorkspace />;
}

function SlackWorkspace() {
  const { commands, notify } = useDashboard();
  const params = useSearchParams();
  const pathname = usePathname();
  const tab = TABS.includes(params.get("tab")) ? params.get("tab") : "interns";
  const view = parseScheduleView(params.get("schedule")) || "all";
  const [syncing, setSyncing] = useState(false);
  const [confirmingRemovals, setConfirmingRemovals] = useState(false);

  // Tab and schedule live in the URL, so a link can open them; changing them doesn't reload the page.
  const setParam = useCallback((key, value, fallback) => {
    const next = new URLSearchParams(params.toString());
    if (!value || value === fallback) next.delete(key);
    else next.set(key, value);
    const text = next.toString();
    window.history.replaceState(null, "", text ? `${pathname}?${text}` : pathname);
  }, [params, pathname]);
  const openTab = useCallback((next) => setParam("tab", next, "interns"), [setParam]);

  const overview = useInternQuery("slack.overview", {});
  // The same request as the Unmatched tab's first view, so opening it reuses the answer.
  const unknown = useInternQuery("slack.unmatched", { show: "unknown" });
  const data = overview.data;
  const enabled = data ? data.enabled !== false : true;
  const problems = data?.problems || [];
  // Paused removals need an admin's go-ahead, so they get their own notice with the button.
  const paused = problems.find((problem) => problem.code === "removals_paused") || null;
  // Finished interns still active in Slack are an Interns-tab matter, with its own notice there.
  const deactivate = problems.find((problem) => problem.code === "deactivate_needed") || null;
  const others = problems.filter((problem) => problem !== paused && problem !== deactivate);
  const workspaceUrl = slackWorkspaceUrl(data?.workspace?.url);

  async function sync() {
    if (syncing) return;
    setSyncing(true);
    try {
      const result = await commands.syncSlack();
      if (!result.ok) {
        notify(slackErrorText(result, "Couldn’t sync with Slack."));
        // A failed sync saves its error on the server; a successful one refreshes every list by itself.
        void overview.refresh();
        return;
      }
      notify(slackSyncText(result.data));
    } finally {
      setSyncing(false);
    }
  }

  return (
    <div className={common.page}>
      <PageHeader title="Slack" description="See which interns are in the Olentra Slack workspace, email the invite link to those who aren’t, choose the channels and @groups they get, message interns from the Slack app, link Slack accounts that didn’t match an intern’s email, and check the connection.">
        <Button variant="secondary" onClick={() => void sync()} disabled={!enabled || syncing}><RefreshCw size={15} /> {syncing ? "Syncing…" : "Sync now"}</Button>
        {workspaceUrl && <a className={quidlo.external} href={workspaceUrl} target="_blank" rel="noreferrer">Open Slack <ExternalLink size={13} /></a>}
      </PageHeader>
      {!enabled && (
        <div className={quidlo.notice} role="status">
          <strong>Slack isn’t connected yet.</strong> Set <code>SLACK_ENABLED=on</code>, <code>SLACK_BOT_TOKEN</code> and <code>SLACK_SIGNING_SECRET</code> on the server, then follow <code>docs/slack-integration.md</code>. Until then you can see who should be in Slack, but not sync or link accounts.
        </div>
      )}
      {enabled && data && (
        <p className={quidlo.syncLine} data-error={Boolean(data.sync?.error)}>
          {slackSyncedText(data.sync?.syncedAt)}{data.sync?.error ? ` · Last sync failed: ${data.sync.error}` : ""}
        </p>
      )}
      {enabled && paused && tab !== "setup" && (
        <div className={styles.callout} role="status">
          <UserMinus size={17} aria-hidden="true" />
          <span>{paused.message}</span>
          {tab !== "rules" && <button type="button" className={styles.textButton} onClick={() => openTab("rules")}>Check the access rules</button>}
          <Button variant="secondary" onClick={() => setConfirmingRemovals(true)}>Apply removals…</Button>
        </div>
      )}
      {enabled && others.length > 0 && tab !== "setup" && (
        <div className={styles.callout} role="status">
          <CircleAlert size={17} aria-hidden="true" />
          <span>{others.length === 1 ? <><strong>Slack setup:</strong> {others[0].message}</> : <><strong>{others.length} things in the Slack setup need a look.</strong></>}</span>
          <button type="button" className={styles.textButton} onClick={() => openTab("setup")}>Open Setup</button>
        </div>
      )}
      {(overview.loading || overview.error) && <QueryStatus query={overview} label="the Slack connection" compact />}
      <Tabs
        items={[
          { id: "interns", label: "Interns" },
          { id: "rules", label: "Access rules" },
          { id: "channels", label: "Channels & groups" },
          { id: "unmatched", label: "Unmatched", count: unknown.data?.counts?.unknown },
          { id: "messages", label: "Messages" },
          { id: "setup", label: "Setup" },
        ]}
        value={tab}
        onChange={openTab}
        label="Slack sections"
      />
      {tab === "interns" && <SlackInterns view={view} onView={(next) => setParam("schedule", next, "all")} enabled={enabled} invite={data?.invite} deactivate={deactivate} onOpenSetup={() => openTab("setup")} onOpenMessages={() => openTab("messages")} />}
      {tab === "rules" && <SlackRules />}
      {tab === "channels" && <SlackChannels enabled={enabled} />}
      {tab === "unmatched" && <SlackUnmatched enabled={enabled} />}
      {tab === "messages" && <SlackMessages enabled={enabled} />}
      {tab === "setup" && <SlackSetup overview={overview} enabled={enabled} onApplyRemovals={() => setConfirmingRemovals(true)} />}
      {confirmingRemovals && (
        <ApplyRemovalsDialog
          problem={paused}
          onOpenRules={tab === "rules" ? null : () => { setConfirmingRemovals(false); openTab("rules"); }}
          onClose={() => setConfirmingRemovals(false)}
        />
      )}
    </div>
  );
}

/**
 * The sync holds back a large wave of removals (usually a rule changed by mistake, or many
 * internships ending together) until an admin lets it go ahead with `confirmRemovals`.
 */
function ApplyRemovalsDialog({ problem, onOpenRules, onClose }) {
  const { commands, notify } = useDashboard();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function apply() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await commands.syncSlack({ confirmRemovals: true });
      if (!result.ok) { setError(slackErrorText(result, "Couldn’t apply the removals.")); return; }
      const { removed = 0, removalsWaiting = 0, errors = 0 } = result.data?.access || {};
      notify(`Removals approved: ${removed} taken out of channels and groups now${removalsWaiting ? `, and the other ${removalsWaiting} over the next few syncs (20 every couple of minutes)` : ""}${errors ? `; ${errors} failed` : ""}.`);
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onOpenChange={(open) => { if (!open && !busy) onClose(); }}
      title="Apply the paused removals?"
      description="Many people would be taken out of channels or groups at once, so the portal waited for you."
    >
      {problem?.message && <p className={styles.pickNote}><strong>{problem.message}</strong></p>}
      <ul className={styles.confirmList}>
        <li>This many at once usually means an access rule was changed, turned off or deleted, or many internships ended together.</li>
        <li>Check the access rules first. If a rule changed by mistake, put it back: the people it still includes aren’t taken out.</li>
        <li>One approval covers this whole wave. The portal takes out 20 now and the rest over the next few syncs, 20 every couple of minutes. If the wave grows bigger than this, it asks again.</li>
        <li>The portal only takes out people it added itself. Anyone who was already in a channel or group stays.</li>
        <li>Your approval is recorded in Staff activity under your name.</li>
      </ul>
      {error && <p className={common.error} role="alert">{error}</p>}
      <div className={quidlo.dialogActions}>
        <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        {onOpenRules && <Button variant="secondary" onClick={onOpenRules} disabled={busy}>Check the access rules</Button>}
        <Button variant="danger" onClick={() => void apply()} disabled={busy}><UserMinus size={15} /> {busy ? "Applying…" : "Apply removals"}</Button>
      </div>
    </Modal>
  );
}
