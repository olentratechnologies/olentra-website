"use client";

import { useCallback, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { CircleAlert, ExternalLink, RefreshCw } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Button, PageHeader, Tabs } from "./DashboardUI";
import SlackInterns from "./SlackInterns";
import SlackUnmatched from "./SlackUnmatched";
import SlackSetup from "./SlackSetup";
import { parseScheduleView } from "@/lib/intern/schedule-split.mjs";
import { slackErrorText, slackSyncedText, slackWorkspaceUrl } from "@/lib/intern/slack-status.mjs";
import common from "./pages.module.css";
import quidlo from "./quidlo.module.css";
import styles from "./slack.module.css";

const TABS = ["interns", "unmatched", "setup"];

/** Which interns are in the Olentra Slack workspace, Slack members nobody is linked to, and the connection. Admin only. */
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
      const { members = 0, linked = 0 } = result.data || {};
      notify(`Synced with Slack: ${members} ${members === 1 ? "member" : "members"} in the workspace${linked ? `, ${linked} newly matched by email` : ""}.`);
    } finally {
      setSyncing(false);
    }
  }

  return (
    <div className={common.page}>
      <PageHeader title="Slack" description="See which interns are in the Olentra Slack workspace, link Slack accounts that didn’t match an intern’s email, and check the connection.">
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
      {enabled && problems.length > 0 && tab !== "setup" && (
        <div className={styles.callout} role="status">
          <CircleAlert size={17} aria-hidden="true" />
          <span>{problems.length === 1 ? <><strong>Slack setup:</strong> {problems[0].message}</> : <><strong>{problems.length} things in the Slack setup need a look.</strong></>}</span>
          <button type="button" className={styles.textButton} onClick={() => openTab("setup")}>Open Setup</button>
        </div>
      )}
      {(overview.loading || overview.error) && <QueryStatus query={overview} label="the Slack connection" compact />}
      <Tabs
        items={[
          { id: "interns", label: "Interns" },
          { id: "unmatched", label: "Unmatched", count: unknown.data?.counts?.unknown },
          { id: "setup", label: "Setup" },
        ]}
        value={tab}
        onChange={openTab}
        label="Slack sections"
      />
      {tab === "interns" && <SlackInterns view={view} onView={(next) => setParam("schedule", next, "all")} enabled={enabled} />}
      {tab === "unmatched" && <SlackUnmatched enabled={enabled} />}
      {tab === "setup" && <SlackSetup overview={overview} enabled={enabled} />}
    </div>
  );
}
