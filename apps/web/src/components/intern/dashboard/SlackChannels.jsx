"use client";

import { useState } from "react";
import { AtSign, CircleAlert, Hash, Lock, Plus, RefreshCw } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Button, EmptyState, Modal, Panel } from "./DashboardUI";
import { SlackSwitchRow } from "./SlackParts";
import { slackAgo, slackChannelName, slackCount, slackErrorText, slackGroupHandle } from "@/lib/intern/slack-status.mjs";
import common from "./pages.module.css";
import quidlo from "./quidlo.module.css";
import styles from "./slack.module.css";

const NO_ROWS = [];

function UsedBy({ names, general = false }) {
  if (general) return <span className={styles.none}>Can’t be used in rules</span>;
  if (!names?.length) return <span className={styles.none}>No rule</span>;
  return <span className={styles.usedBy}>{names.map((name) => <span key={name} className={styles.ruleName}>{name}</span>)}</span>;
}

/**
 * The workspace's channels and user groups as the portal last read them from Slack, which rules use
 * each one, and creating new ones. Private channels are listed only once the app is in them.
 */
export default function SlackChannels({ enabled }) {
  const { commands, notify } = useDashboard();
  const query = useInternQuery("slack.targets", {});
  const data = query.data;
  const channels = data?.channels || NO_ROWS;
  const groups = data?.userGroups || NO_ROWS;
  const groupsAvailable = data ? data.userGroupsAvailable !== false : true;
  const [refreshing, setRefreshing] = useState(false);
  const [creating, setCreating] = useState(""); // "channel" or "group"

  async function refresh() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const result = await commands.slackTargets(true);
      if (!result.ok) { notify(slackErrorText(result, "Couldn’t read the channels and groups from Slack.")); return; }
      // Reading with refresh saves Slack's lists; this page's copy is then read again.
      await query.refresh();
      const read = result.data || {};
      notify(`Read ${slackCount(read.channels?.length, "channel")}${read.userGroupsAvailable === false ? "" : ` and ${slackCount(read.userGroups?.length, "user group")}`} from Slack.`);
    } finally {
      setRefreshing(false);
    }
  }

  const readLine = !data ? "" : data.syncedAt ? `Read from Slack ${slackAgo(data.syncedAt)}` : "Not read from Slack yet";
  return (
    <>
      <div className={styles.tabHead}>
        <p className={styles.readLine} data-error={Boolean(data?.error)}>{readLine}{data?.error ? ` · The last read failed: ${data.error}` : ""}</p>
        <div className={styles.tabActions}>
          <Button variant="secondary" onClick={() => void refresh()} disabled={!enabled || refreshing} title={enabled ? undefined : "Connect Slack first"}>
            <RefreshCw size={15} /> {refreshing ? "Refreshing…" : "Refresh from Slack"}
          </Button>
          {groupsAvailable && (
            <Button variant="secondary" onClick={() => setCreating("group")} disabled={!enabled} title={enabled ? undefined : "Connect Slack first"}>
              <AtSign size={15} /> Create user group
            </Button>
          )}
          <Button onClick={() => setCreating("channel")} disabled={!enabled} title={enabled ? undefined : "Connect Slack first"}>
            <Plus size={15} /> Create channel
          </Button>
        </div>
      </div>
      <div className={styles.stack}>
        <Panel aria-busy={query.loading || query.refreshing}>
          <div className={styles.panelHead}>
            <h2><Hash size={18} aria-hidden="true" /> Channels{data ? <span className={styles.headCount}>{channels.length.toLocaleString("en-US")}</span> : null}</h2>
          </div>
          <p className={styles.hint}>
            <Lock size={12} aria-hidden="true" /> Private channels only appear here after you invite @Olentra Portal to them in Slack: open the channel and send <code className={styles.code}>/invite @Olentra Portal</code>. Archived channels aren’t listed.
          </p>
          <QueryStatus query={query} label="channels and groups" />
          {data && !channels.length ? (
            <EmptyState title="No channels yet" description={enabled ? "Press Refresh from Slack to read them, or create one." : "Channels show up here once Slack is connected."} />
          ) : channels.length > 0 && (
            <div className={common.tableWrap}>
              <table className={`${common.table} ${styles.targetTable}`}>
                <thead>
                  <tr>
                    <th>Channel</th>
                    <th>Members</th>
                    <th>Used by</th>
                  </tr>
                </thead>
                <tbody>
                  {channels.map((channel) => (
                    <tr key={channel.id}>
                      <td>
                        <span className={styles.target}>
                          <strong>#{channel.name}{channel.isPrivate && <Lock size={12} aria-hidden="true" />}</strong>
                          <small>{channel.isPrivate ? "Private" : "Public"}{channel.isGeneral ? " · Everyone in the workspace is in it" : ""}</small>
                          {channel.isPrivate && !channel.botIsMember && (
                            <small className={styles.warnText}><CircleAlert size={12} aria-hidden="true" /> Invite @Olentra Portal to it in Slack so the portal can add people.</small>
                          )}
                        </span>
                      </td>
                      <td>{channel.memberCount == null ? <span className={styles.none}>—</span> : channel.memberCount.toLocaleString("en-US")}</td>
                      <td><UsedBy names={channel.usedBy} general={channel.isGeneral} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
        <Panel aria-busy={query.loading || query.refreshing}>
          <div className={styles.panelHead}>
            <h2><AtSign size={18} aria-hidden="true" /> User groups{data && groupsAvailable ? <span className={styles.headCount}>{groups.length.toLocaleString("en-US")}</span> : null}</h2>
          </div>
          {!groupsAvailable ? (
            <p className={styles.planNote}>
              <CircleAlert size={14} aria-hidden="true" />
              <span>User groups need a paid Slack plan, so they’re off. Channels still work. Once the plan has user groups again, press Refresh from Slack.</span>
            </p>
          ) : (
            <>
              <p className={styles.hint}>People mention a user group with its @handle to reach everyone in it. Turned-off groups aren’t listed.</p>
              {data && !groups.length ? (
                <EmptyState title="No user groups yet" description={enabled ? "Create one, then add it to an access rule." : "User groups show up here once Slack is connected."} />
              ) : groups.length > 0 && (
                <div className={common.tableWrap}>
                  <table className={`${common.table} ${styles.targetTable}`}>
                    <thead>
                      <tr>
                        <th>User group</th>
                        <th>Members</th>
                        <th>Used by</th>
                      </tr>
                    </thead>
                    <tbody>
                      {groups.map((group) => (
                        <tr key={group.id}>
                          <td>
                            <span className={styles.target}>
                              <strong>@{group.handle}</strong>
                              <small>{[group.name, group.description].filter(Boolean).join(" · ")}</small>
                            </span>
                          </td>
                          <td>{(Number(group.members) || 0).toLocaleString("en-US")}</td>
                          <td><UsedBy names={group.usedBy} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </Panel>
      </div>
      {creating === "channel" && <CreateChannelDialog onClose={() => setCreating("")} />}
      {creating === "group" && <CreateGroupDialog onClose={() => setCreating("")} />}
    </>
  );
}

function CreateChannelDialog({ onClose }) {
  const { commands, notify } = useDashboard();
  const [name, setName] = useState("");
  const [isPrivate, setIsPrivate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const slackName = slackChannelName(name);

  async function create() {
    if (busy) return;
    if (!slackName) { setError("Give the channel a name (letters, numbers and hyphens)."); return; }
    setBusy(true);
    setError("");
    try {
      const result = await commands.createSlackChannel({ name: name.trim(), isPrivate });
      if (!result.ok) { setError(slackErrorText(result, "Couldn’t create the channel.")); return; }
      const channel = result.data || {};
      notify(`Created the ${channel.isPrivate ? "private " : ""}channel #${channel.name || slackName} in Slack. Add it to an access rule to put interns in it.`);
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title="Create a Slack channel" description="The portal creates it in Slack and joins it, so it can add interns to it.">
      <div className={styles.form}>
        <label className={common.field}>
          Channel name
          <input
            value={name}
            maxLength={80}
            placeholder="For example: Batch 3 interns"
            autoComplete="off"
            onChange={(event) => { setName(event.target.value); setError(""); }}
            onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void create(); } }}
            disabled={busy}
          />
        </label>
        <p className={styles.fieldNote} aria-live="polite">
          {slackName ? <>Slack will call it <strong>#{slackName}</strong>.</> : "Lower-case letters, numbers and hyphens. Spaces become hyphens."}
        </p>
        <SlackSwitchRow
          label="Private channel"
          help="Only people who are added can see it. The portal can still add interns, because it creates the channel and stays in it."
          checked={isPrivate}
          onChange={setIsPrivate}
          disabled={busy}
        />
        {error && <p className={`${common.error} ${styles.formError}`} role="alert">{error}</p>}
      </div>
      <div className={quidlo.dialogActions}>
        <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button onClick={() => void create()} disabled={busy || !slackName}><Plus size={15} /> {busy ? "Creating…" : "Create channel"}</Button>
      </div>
    </Modal>
  );
}

function CreateGroupDialog({ onClose }) {
  const { commands, notify } = useDashboard();
  const [name, setName] = useState("");
  // The @handle follows the name until it is typed in.
  const [handle, setHandle] = useState(null);
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const shownHandle = handle === null ? slackGroupHandle(name) : handle;
  const finalHandle = slackGroupHandle(shownHandle);

  async function create() {
    if (busy) return;
    if (!name.trim() || !finalHandle) { setError("Give the user group a name and an @handle (letters, numbers, hyphens)."); return; }
    setBusy(true);
    setError("");
    try {
      const result = await commands.createSlackUserGroup({ name: name.trim(), handle: finalHandle, description: description.trim() });
      if (!result.ok) { setError(slackErrorText(result, "Couldn’t create the user group.")); return; }
      notify(`Created the user group @${result.data?.handle || finalHandle} in Slack. Add it to an access rule to put interns in it.`);
      onClose();
    } finally {
      setBusy(false);
    }
  }

  const edit = (setter) => (event) => { setter(event.target.value); setError(""); };
  return (
    <Modal open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title="Create a Slack user group" description="People mention it with its @handle to reach everyone in it. The portal fills it from your access rules.">
      <div className={styles.form}>
        <label className={common.field}>
          Name
          <input value={name} maxLength={80} placeholder="For example: Batch 3 interns" autoComplete="off" onChange={edit(setName)} disabled={busy} />
        </label>
        <label className={common.field}>
          @handle
          <input value={shownHandle} maxLength={22} placeholder="batch-3-interns" autoComplete="off" spellCheck={false} onChange={edit(setHandle)} disabled={busy} />
        </label>
        <p className={styles.fieldNote} aria-live="polite">
          {finalHandle ? <>People will mention it as <strong>@{finalHandle}</strong>.</> : "Lower-case letters, numbers, hyphens, dots and underscores, at most 21."}
        </p>
        <label className={common.field}>
          Description <span className={styles.optional}>(optional)</span>
          <input value={description} maxLength={140} placeholder="Who’s in it, in a few words" autoComplete="off" onChange={edit(setDescription)} disabled={busy} />
        </label>
        {error && <p className={`${common.error} ${styles.formError}`} role="alert">{error}</p>}
      </div>
      <div className={quidlo.dialogActions}>
        <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button onClick={() => void create()} disabled={busy || !name.trim() || !finalHandle}><AtSign size={15} /> {busy ? "Creating…" : "Create user group"}</Button>
      </div>
    </Modal>
  );
}
