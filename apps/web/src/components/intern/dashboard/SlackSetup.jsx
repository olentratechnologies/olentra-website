"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Check, CheckCircle2, CircleAlert, CircleDashed, Copy, Settings2, Webhook } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { Button, Panel } from "./DashboardUI";
import SlackInviteLink from "./SlackInviteLink";
import SlackBatchChannels, { SlackWorkspaceSwitch } from "./SlackBatchChannels";
import { slackAgo, slackDateTime, slackWorkspaceUrl } from "@/lib/intern/slack-status.mjs";
import styles from "./slack.module.css";

// Slack sends workspace events here. Hard-coded like the Zoom webhook URL on the Attendance page.
const EVENTS_URL = "https://ws.olentratechnologies.com/integrations/slack/events";
const STATE_ICONS = { ok: CheckCircle2, warn: CircleAlert, off: CircleDashed };
const NOT_CONNECTED = "Not connected yet.";
// The Invite link card shows the link's own state, so these aren't repeated in the list above it.
const LINK_PROBLEMS = new Set(["invite_link_expired", "invite_link_expiring"]);
// The Switch workspace card explains this one and has the button for it.
const SWITCH_PROBLEMS = new Set(["workspace_changed"]);

function SetupItem({ state, label, children }) {
  const Icon = STATE_ICONS[state] || CircleDashed;
  return (
    <li className={styles.item} data-state={state}>
      <Icon size={18} aria-hidden="true" />
      <span><strong>{label}</strong><small>{children}</small></span>
    </li>
  );
}

/**
 * The workspace invite link, the connection checklist from `slack.overview`, setup problems, and
 * the URL to paste into Slack. Sync now (in the page header) also checks the token, permissions and
 * plan again. Paused removals are let through with `onApplyRemovals`, which asks first.
 */
export default function SlackSetup({ overview, enabled, onApplyRemovals }) {
  const headingId = useId();
  const data = overview.data;
  const change = data?.workspaceSwitch || null;
  const problems = (data?.problems || []).filter((problem) => !LINK_PROBLEMS.has(problem.code) && !(change && SWITCH_PROBLEMS.has(problem.code)));
  return (
    <div className={styles.setup}>
      {change && <SlackWorkspaceSwitch change={change} onSwitched={() => void overview.refresh()} />}
      {data?.invite && <SlackInviteLink key={data.invite.updatedOn || "never"} invite={data.invite} />}
      {problems.length > 0 && (
        <section className={styles.problems} aria-labelledby={headingId}>
          <h2 id={headingId}><CircleAlert size={18} aria-hidden="true" /> {problems.length === 1 ? "1 thing to check" : `${problems.length} things to check`}</h2>
          <ul>
            {problems.map((problem, index) => (
              <li key={`${problem.code}-${index}`}>
                {problem.message} {problem.code && <code>{problem.code}</code>}
                {problem.code === "removals_paused" && onApplyRemovals && (
                  <div className={styles.problemActions}>
                    <Button variant="secondary" onClick={onApplyRemovals} disabled={!enabled}>Apply removals…</Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {data && (
        <Panel>
          <div className={styles.panelHead}>
            <h2><Settings2 size={18} aria-hidden="true" /> Slack connection</h2>
          </div>
          <Checklist data={data} enabled={enabled} />
          {enabled && data.counts && (
            <p className={styles.counts}>
              <span><b>{data.counts.members ?? 0}</b> Slack {data.counts.members === 1 ? "member" : "members"}</span>
              <span><b>{data.counts.linked ?? 0}</b> linked to interns</span>
              <span><b>{data.counts.unmatched ?? 0}</b> unmatched</span>
            </p>
          )}
        </Panel>
      )}
      {data && <SlackBatchChannels enabled={enabled && !change} leftOut={data.scope?.leftOut || 0} onChanged={() => void overview.refresh()} />}
      <Panel>
        <div className={styles.panelHead}>
          <h2><Webhook size={18} aria-hidden="true" /> Events URL</h2>
        </div>
        <p className={styles.hint}>In the Slack app, turn on Event Subscriptions and paste this as the Request URL. Slack checks it straight away, so put the Slack settings on the server first.</p>
        <CopyField value={EVENTS_URL} label="Slack events request URL" />
      </Panel>
    </div>
  );
}

function Checklist({ data, enabled }) {
  const { workspace, bot, scopes, userGroups, events, sync } = data;
  const workspaceUrl = slackWorkspaceUrl(workspace?.url);
  const checked = Boolean(workspace);
  const missing = scopes?.missing || [];
  return (
    <ul className={styles.items}>
      <SetupItem state={!enabled ? "off" : checked ? "ok" : "warn"} label="Workspace">
        {!enabled ? NOT_CONNECTED : checked ? (
          <>
            Connected to {workspace.name || workspace.domain || "the workspace"}
            {workspaceUrl && <> at <a href={workspaceUrl} target="_blank" rel="noreferrer">{workspaceUrl.replace(/^https:\/\//, "").replace(/\/$/, "")}</a></>}.
            {workspace.checkedAt ? ` Checked ${slackAgo(workspace.checkedAt)}.` : ""}
          </>
        ) : "Couldn’t read the workspace yet. Fix any problem above, then press Sync now."}
      </SetupItem>
      <SetupItem state={!enabled ? "off" : bot ? "ok" : "warn"} label="App in Slack">
        {!enabled ? NOT_CONNECTED : bot ? `The portal works in Slack as ${bot.name || "the Olentra Portal app"}.` : "The app’s bot user wasn’t found. Check that the app is installed in the workspace."}
      </SetupItem>
      <SetupItem state={!enabled || !checked ? "off" : missing.length ? "warn" : "ok"} label="Permissions">
        {!enabled ? NOT_CONNECTED : !checked ? "Not checked yet." : missing.length ? (
          <>
            Missing{" "}
            <span className={styles.scopes}>{missing.map((scope) => <code key={scope} className={styles.code}>{scope}</code>)}</span>
            Add {missing.length === 1 ? "it" : "them"} under OAuth &amp; Permissions in the Slack app, then reinstall the app.
          </>
        ) : "The app has every permission the portal needs."}
      </SetupItem>
      <SetupItem state={userGroups === "available" ? "ok" : userGroups === "unavailable" ? "warn" : "off"} label="User groups">
        {userGroups === "available" ? "Available on your plan." : userGroups === "unavailable" ? "Not available on your plan: needs a paid Slack plan." : "Not checked yet."}
      </SetupItem>
      <SetupItem state={!enabled ? "off" : !events?.lastReceivedAt || events.failed ? "warn" : "ok"} label="Events from Slack">
        {!enabled ? NOT_CONNECTED : <EventsText events={events} />}
      </SetupItem>
      <SetupItem state={!enabled ? "off" : sync?.error ? "warn" : sync?.syncedAt ? "ok" : "off"} label="Sync">
        {!enabled ? NOT_CONNECTED : (
          <>
            {sync?.syncedAt ? `Last synced ${slackAgo(sync.syncedAt)}.` : "Not synced yet."}
            {sync?.error ? ` The last sync${sync.failedAt ? ` (${slackDateTime(sync.failedAt)})` : ""} failed: ${sync.error}` : ""}
            {" "}It runs by itself. Sync now, at the top of the page, runs it straight away and checks the connection again.
          </>
        )}
      </SetupItem>
    </ul>
  );
}

function EventsText({ events }) {
  const pending = events?.pending || 0, failed = events?.failed || 0;
  const backlog = [pending ? `${pending} waiting to be processed` : "", failed ? `${failed} couldn’t be processed` : ""].filter(Boolean).join(", ");
  if (!events?.lastReceivedAt) return <>No events received yet. Check that Event Subscriptions is on and uses the events URL below.{backlog ? ` ${backlog}.` : ""}</>;
  return <>Last event {slackAgo(events.lastReceivedAt)}.{backlog ? ` ${backlog[0].toUpperCase()}${backlog.slice(1)}.` : " Nothing waiting."}</>;
}

function CopyField({ value, label }) {
  const { notify } = useDashboard();
  const input = useRef(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      input.current?.focus();
      input.current?.select();
      notify("Your browser blocked copying. The URL is selected: press Ctrl+C (⌘C on a Mac).");
    }
  }

  return (
    <div className={styles.copyField}>
      <input ref={input} readOnly value={value} aria-label={label} onFocus={(event) => event.target.select()} />
      <Button variant="secondary" onClick={() => void copy()}>
        {copied ? <Check size={15} /> : <Copy size={15} />} {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}
