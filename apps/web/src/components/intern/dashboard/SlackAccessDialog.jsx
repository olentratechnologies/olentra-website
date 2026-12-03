"use client";

import { useEffect, useState } from "react";
import { CircleAlert, Plus } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Button, Modal } from "./DashboardUI";
import { SLACK_ACCESS_STATUS_LABELS, slackAccessWhy, slackErrorText, slackTargetLabel } from "@/lib/intern/slack-status.mjs";
import common from "./pages.module.css";
import quidlo from "./quidlo.module.css";
import styles from "./slack.module.css";

const NO_ROWS = [];
const keyOf = (kind, id) => `${kind}:${id}`;
/** What an admin can do with each item: `on` is what `slack.access.set` is sent. */
const ACTIONS = {
  in: { label: "Take out", on: false },
  adding: { label: "Take out", on: false },
  error: { label: "Take out", on: false },
  left: { label: "Add again", on: true },
  excluded: { label: "Add back", on: true },
  not_added: { label: "Add", on: true },
  removing: { label: "Keep", on: true, title: "Keep them in it: the portal won’t take them out" },
};

/** What just happened, for the line under the list. */
function changeNote(target, on, view, who, deactivated) {
  const after = view?.items?.find((item) => item.kind === target.kind && item.id === target.id);
  if (on) {
    if (!view?.inSlack) return deactivated ? `${target.label} is added if their Slack account is turned back on.` : `${target.label} is added once ${who} joins Slack.`;
    if (after?.status === "in") return `${who} stays in ${target.label}.`;
    return `Adding ${who} to ${target.label}. It takes a minute or two.`;
  }
  if (after?.status === "removing") return `Taking ${who} out of ${target.label}.`;
  if (target.status === "in") return `${who} stays in ${target.label}: they were in it before the portal added them, and the portal only takes out people it added.`;
  return `${who} won’t be added to ${target.label}.`;
}

/**
 * One intern's channels and user groups: what the access rules give them, what an admin added or
 * took out by hand, and where each stands in Slack. Changes go through `slack.access.set`, which
 * answers with the new list.
 */
export default function SlackAccessDialog({ row, enabled, onClose }) {
  const { commands } = useDashboard();
  const query = useInternQuery("slack.access", { applicationId: row.applicationId });
  const targets = useInternQuery("slack.targets", {});
  // A change answers with the new list straight away; the next read replaces it.
  const [latest, setLatest] = useState(null);
  useEffect(() => { setLatest(null); }, [query.data]);
  const view = latest || query.data;
  const items = view?.items || NO_ROWS;
  const [busy, setBusy] = useState(""); // the item being changed
  const [choice, setChoice] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const who = view?.name || row.name || row.email || "This intern";
  const deactivated = row.status === "deactivated";

  const listed = new Set(items.map((item) => keyOf(item.kind, item.id)));
  const channelOptions = (targets.data?.channels || NO_ROWS).filter((channel) => !channel.isGeneral && !listed.has(keyOf("channel", channel.id)));
  const groupOptions = targets.data?.userGroupsAvailable === false ? NO_ROWS : (targets.data?.userGroups || NO_ROWS).filter((group) => !listed.has(keyOf("usergroup", group.id)));
  const options = [
    ...channelOptions.map((channel) => ({ key: keyOf("channel", channel.id), kind: "channel", id: channel.id, label: `#${channel.name}` })),
    ...groupOptions.map((group) => ({ key: keyOf("usergroup", group.id), kind: "usergroup", id: group.id, label: `@${group.handle}` })),
  ];

  async function change(target, on) {
    const key = keyOf(target.kind, target.id);
    if (busy) return false;
    setBusy(key);
    setError("");
    setNote("");
    try {
      const result = await commands.setSlackAccess({ applicationId: row.applicationId, kind: target.kind, targetId: target.id, on });
      if (!result.ok) { setError(slackErrorText(result, on ? `Couldn’t add ${target.label}.` : `Couldn’t take out ${target.label}.`)); return false; }
      setLatest(result.data);
      setNote(changeNote(target, on, result.data, who, deactivated));
      return true;
    } finally {
      setBusy("");
    }
  }

  async function addChosen() {
    const target = options.find((option) => option.key === choice);
    if (!target) return;
    if (await change(target, true)) setChoice("");
  }

  return (
    <Modal
      open
      onOpenChange={(open) => { if (!open && !busy) onClose(); }}
      title={`Channels & groups for ${who}`}
      description="Where they should be in Slack, why, and whether the portal has added them yet."
      className={styles.accessModal}
    >
      {view && !view.inSlack && (
        <p className={styles.planNote}>
          <CircleAlert size={14} aria-hidden="true" />
          <span>
            {deactivated
              ? "Their Slack account is deactivated, so the portal doesn’t add them anywhere."
              : `${who} isn’t in Slack yet, so nothing is listed. Once they join, the portal adds them to what the access rules give them, and to anything you add here now.`}
          </span>
        </p>
      )}
      {view && !view.eligible && (
        <p className={styles.planNote}>
          <CircleAlert size={14} aria-hidden="true" />
          <span>Their internship has ended, so the portal won’t add them anywhere new. They keep what rules marked “Keep them in these after their internship ends” give them.</span>
        </p>
      )}
      <QueryStatus query={query} label="their channels and groups" compact />
      {view && view.inSlack && !items.length && <p className={styles.pickNote}>No channels or groups yet: no access rule includes them, and none were added by hand.</p>}
      {items.length > 0 && (
        <>
          <ul className={styles.accessList}>
            {items.map((item) => {
              const key = keyOf(item.kind, item.id);
              const label = slackTargetLabel(item.kind, item.name);
              const action = ACTIONS[item.status];
              // Nothing to take out when they were in it already and no rule or admin put them there:
              // the portal never removes people it didn't add.
              const alreadyThere = item.status === "in" && !item.reasons?.length && !item.byRule;
              const canAct = action && (!action.on || view.eligible) && !alreadyThere;
              return (
                <li key={key} className={styles.accessItem} aria-busy={busy === key}>
                  <div className={styles.accessName}>
                    <strong title={label === item.name ? undefined : item.id}>{label}</strong>
                    <small>{slackAccessWhy(item)}</small>
                    {item.status === "error" && item.lastError && <small className={styles.warnText}><CircleAlert size={12} aria-hidden="true" /> {item.lastError}</small>}
                    {item.problem && item.problem !== item.lastError && <small className={styles.warnText}><CircleAlert size={12} aria-hidden="true" /> {item.problem}</small>}
                  </div>
                  <div className={styles.accessSide}>
                    <span className={styles.accessStatus} data-status={item.status}>{SLACK_ACCESS_STATUS_LABELS[item.status] || item.status}</span>
                    {canAct && (
                      <Button
                        variant={action.on ? "secondary" : "ghost"}
                        title={action.title}
                        onClick={() => void change({ kind: item.kind, id: item.id, label, status: item.status }, action.on)}
                        disabled={Boolean(busy) || !enabled}
                      >
                        {action.label}
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          <p className={styles.fieldNote}>Take out only removes people the portal added. If they were in a channel or group before, they stay in it.</p>
        </>
      )}
      {note && <p className={styles.changeNote} role="status">{note}</p>}
      {error && <p className={`${common.error} ${styles.formError}`} role="alert">{error}</p>}
      {view && view.eligible && (
        <div className={styles.accessAdd}>
          <label className={common.field}>
            Add a channel or group
            <select value={choice} onChange={(event) => { setChoice(event.target.value); setError(""); }} disabled={Boolean(busy) || !enabled || !targets.data}>
              <option value="">{!targets.data ? "Loading…" : options.length ? "Choose one…" : "Nothing else to add"}</option>
              {channelOptions.length > 0 && (
                <optgroup label="Channels">
                  {channelOptions.map((channel) => {
                    const blocked = channel.isPrivate && !channel.botIsMember;
                    return (
                      <option key={channel.id} value={keyOf("channel", channel.id)} disabled={blocked}>
                        #{channel.name}{channel.isPrivate ? " (private)" : ""}{blocked ? " · invite @Olentra Portal first" : ""}
                      </option>
                    );
                  })}
                </optgroup>
              )}
              {groupOptions.length > 0 && (
                <optgroup label="User groups">
                  {groupOptions.map((group) => <option key={group.id} value={keyOf("usergroup", group.id)}>@{group.handle}{group.name ? ` · ${group.name}` : ""}</option>)}
                </optgroup>
              )}
            </select>
          </label>
          <Button variant="secondary" onClick={() => void addChosen()} disabled={!choice || Boolean(busy) || !enabled}><Plus size={15} /> Add</Button>
        </div>
      )}
      <div className={`${quidlo.dialogActions} ${styles.accessDone}`}>
        <Button variant="ghost" onClick={onClose} disabled={Boolean(busy)}>Done</Button>
      </div>
    </Modal>
  );
}
