"use client";

import { useEffect, useId, useState } from "react";
import { ArrowLeftRight, Hash, Layers, Lock } from "lucide-react";
import { useInternQuery } from "../useInternQuery";
import { useDashboard } from "./DashboardProvider";
import { Button, Panel } from "./DashboardUI";
import QueryStatus from "./QueryStatus";
import { SlackSwitchRow } from "./SlackParts";
import { slackErrorText } from "@/lib/intern/slack-status.mjs";
import common from "./pages.module.css";
import styles from "./slack.module.css";

const STATUS = {
  ready: { label: "Channels ready", tone: "in" },
  pending: { label: "Creating…", tone: "adding" },
  needs_attention: { label: "Needs your attention", tone: "error" },
  none: { label: "No channels yet", tone: "not_added" },
};

/**
 * Setup tab → Batch channels. Each batch gets two private announcement channels (full-time and
 * part-time) and a public help channel, with the rules that put its interns in them. They're made
 * when a batch is created (if the switch is on) or from the button here. "Slack starts with batch"
 * leaves earlier batches out of Slack altogether.
 */
export default function SlackBatchChannels({ enabled, leftOut = 0, onChanged }) {
  const { commands, notify } = useDashboard();
  const query = useInternQuery("slack.batches", {});
  const selectId = useId();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const data = query.data;
  // The sync makes the channels within a couple of minutes: look again every few seconds while a batch is waiting.
  const waiting = Boolean(data?.batches.some((row) => row.status === "pending"));
  const refresh = query.refresh;
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setInterval(() => void refresh(), 5000);
    return () => clearInterval(timer);
  }, [waiting, refresh]);

  async function act(key, action, done) {
    if (busy) return;
    setBusy(key);
    setError("");
    try {
      const result = await action();
      if (!result.ok) { setError(slackErrorText(result, "Couldn’t save that.")); return; }
      notify(done);
      await query.refresh();
      onChanged?.();
    } finally {
      setBusy("");
    }
  }

  return (
    <Panel aria-busy={Boolean(busy)}>
      <div className={styles.panelHead}>
        <h2><Layers size={18} aria-hidden="true" /> Batch channels</h2>
      </div>
      <p className={styles.hint}>
        Every batch gets three channels: <code className={styles.code}>batchN-announcements-fulltime</code> and{" "}
        <code className={styles.code}>batchN-announcements-parttime</code> (private), and <code className={styles.code}>batchN-help</code> (public).
        Interns are put in the ones for their batch and schedule as soon as they join Slack, and taken out when their internship ends.
        Slack adds everyone to #general by itself.
      </p>
      <QueryStatus query={query} label="batch channels" compact />
      {data && <>
        <SlackSwitchRow
          label="Create channels for new batches"
          help="When an admin creates a batch under Settings → Batches, its three channels are made in Slack within a couple of minutes."
          checked={data.autoCreate}
          disabled={!enabled || Boolean(busy)}
          onChange={(on) => void act("auto", () => commands.saveSlackBatchSettings({ autoCreate: on }), on ? "New batches now get their Slack channels by themselves." : "New batches no longer get Slack channels by themselves.")}
        />
        <label className={common.field} htmlFor={selectId}>
          Slack starts with batch
          <select
            id={selectId}
            value={data.fromBatch || ""}
            disabled={!enabled || Boolean(busy)}
            onChange={(event) => { const value = event.target.value; void act("from", () => commands.saveSlackBatchSettings({ fromBatch: value }), value ? `Slack now starts with ${value}. Earlier batches are left out.` : "Every batch is now included in Slack."); }}
          >
            <option value="">Every batch</option>
            {data.batches.map((row) => <option key={row.batch} value={row.batch}>{row.batch}</option>)}
          </select>
        </label>
        <p className={styles.fieldNote}>
          {data.fromBatch
            ? <>Interns of batches before {data.fromBatch} aren’t invited, listed or put in channels{leftOut ? <> ({leftOut} still interning {leftOut === 1 ? "is" : "are"} left out)</> : null}. Someone you link by hand is still managed.</>
            : "Use this when earlier batches use another Slack workspace: they’re then left out here."}
        </p>
        <ul className={`${styles.accessList} ${styles.batchList}`} aria-label="Batches and their Slack channels">
          {data.batches.map((row) => {
            const status = STATUS[row.status] || STATUS.none;
            return (
              <li key={row.batch} className={styles.accessItem} aria-busy={busy === row.batch}>
                <div className={styles.accessName}>
                  <strong>{row.batch}</strong>
                  {row.outside ? <small>Before {data.fromBatch}: left out of Slack.</small>
                    : row.error ? <small className={styles.warnText}>{row.error}</small>
                    : row.channels.length ? (
                      <small className={styles.batchChannelNames}>
                        {row.channels.map((channel) => (
                          <span key={channel.kind}>{channel.isPrivate ? <Lock size={11} aria-label="Private" /> : <Hash size={11} aria-label="Public" />}{channel.name.replace(/^#/, "")}</span>
                        ))}
                      </small>
                    ) : <small>Its three channels haven’t been made.</small>}
                </div>
                <div className={styles.accessSide}>
                  {!row.outside && <span className={styles.accessStatus} data-status={status.tone}>{status.label}</span>}
                  {!row.outside && row.status !== "ready" && row.status !== "pending" && (
                    <Button
                      variant="secondary"
                      disabled={!enabled || Boolean(busy)}
                      onClick={() => void act(row.batch, () => commands.createSlackBatchChannels(row.batch), `${row.batch}’s Slack channels are being set up. Channels that already exist are kept as they are.`)}
                    >
                      {busy === row.batch ? "Starting…" : row.status === "needs_attention" ? "Try again" : "Create Slack channels"}
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
        {error && <p className={styles.formError} role="alert">{error}</p>}
      </>}
    </Panel>
  );
}

/**
 * Shown when the server's Slack token is for another workspace than the saved data. Nothing syncs
 * until an admin types the new workspace's name: the old links, access records, invites and invite
 * link are cleared, and rules are switched off. Nothing changes in Slack itself.
 */
export function SlackWorkspaceSwitch({ change, onSwitched }) {
  const { commands, notify } = useDashboard();
  const inputId = useId();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const matches = typed.trim().toLowerCase() === String(change.to.name || "").toLowerCase();

  async function confirm() {
    if (busy || !matches) return;
    setBusy(true);
    setError("");
    try {
      const result = await commands.switchSlackWorkspace(typed.trim());
      if (!result.ok) { setError(slackErrorText(result, "Couldn’t switch the workspace.")); return; }
      notify(`The portal now works with ${change.to.name}. Add its invite link, then check the access rules.`);
      onSwitched?.();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={styles.problems} aria-busy={busy}>
      <h2><ArrowLeftRight size={18} aria-hidden="true" /> Switch to {change.to.name}?</h2>
      <p className={styles.switchText}>
        The server’s Slack token is now for <strong>{change.to.name}</strong>, but everything saved here is from <strong>{change.from.name || change.from.id}</strong>.
        Nothing is synced until you switch.
      </p>
      <ul>
        <li>{change.linked === 1 ? "1 intern’s link" : `${change.linked} interns’ links`} to a Slack account in {change.from.name || "the old workspace"} are removed. People are matched again by email as they join {change.to.name}.</li>
        <li>The invite link, sent invites and per-intern channel changes are cleared, and automatic invites, welcome and farewell messages are switched off.</li>
        <li>Every access rule is switched off, because its channels belong to the old workspace.</li>
        <li>Nothing is changed inside either Slack workspace.</li>
      </ul>
      <div className={styles.switchForm}>
        <label className={common.field} htmlFor={inputId}>
          Type the new workspace’s name to confirm
          <input id={inputId} value={typed} placeholder={change.to.name} autoComplete="off" spellCheck={false} disabled={busy} onChange={(event) => { setTyped(event.target.value); setError(""); }} />
        </label>
        <Button variant="danger" disabled={busy || !matches} onClick={() => void confirm()}>{busy ? "Switching…" : "Switch workspace"}</Button>
      </div>
      {error && <p className={styles.formError} role="alert">{error}</p>}
    </section>
  );
}
