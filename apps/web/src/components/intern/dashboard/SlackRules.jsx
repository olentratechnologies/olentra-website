"use client";

import { useId, useMemo, useState } from "react";
import { useBatchScope } from "./BatchScope";
import { ALL_BATCHES } from "@/lib/intern/batch-scope.mjs";
import { CircleAlert, Info, ListChecks, Lock, Pencil, Plus, Trash2, Users } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Button, Modal, Panel, SearchBox } from "./DashboardUI";
import { SlackSwitchRow, SlackTargetChip } from "./SlackParts";
import { slackAgo, slackAudienceText, slackCount, slackErrorText, slackTargetLabel } from "@/lib/intern/slack-status.mjs";
import common from "./pages.module.css";
import quidlo from "./quidlo.module.css";
import settings from "./settings.module.css";
import styles from "./slack.module.css";

const NO_ROWS = [];
const SCHEDULES = [{ id: "full_time", label: "Full-time" }, { id: "part_time", label: "Part-time" }];
/** Pickers get a search box once they have more choices than this. */
const SEARCH_FROM = 8;
const HOW_IT_WORKS = [
  "The portal adds interns who match once they’re in Slack.",
  "It only takes out people it added itself, never anyone who was already there.",
  "Someone who leaves a channel isn’t added back by itself.",
];

/** What `slack.rules.save` takes, from a rule as `slack.rules.list` shows it. */
const ruleInput = (rule, patch = {}) => ({
  id: rule.id,
  name: rule.name,
  audience: { programIds: [...(rule.audience?.programIds || [])], schedules: [...(rule.audience?.schedules || [])], batches: [...(rule.audience?.batches || [])] },
  channelIds: (rule.channels || []).map((channel) => channel.id),
  userGroupIds: (rule.userGroups || []).map((group) => group.id),
  keepAfterEnd: rule.keepAfterEnd === true,
  enabled: rule.enabled !== false,
  ...patch,
});

/**
 * Why saving a rule as it stands would be refused: the server only takes channels and groups Slack
 * still lists, and no user groups when the plan has none. "" when nothing stands in the way.
 */
function staleTargetsHint(rule, groupsAvailable) {
  const gone = rule.channels.some((channel) => !String(channel.name).startsWith("#")) || rule.userGroups.some((group) => !String(group.name).startsWith("@"));
  if (gone) return " Edit the rule and untick the channels or groups Slack doesn’t list any more.";
  if (!groupsAvailable && rule.userGroups.length) return " Edit the rule: user groups are off on your Slack plan, so they have to come off it.";
  return "";
}

/**
 * Access rules: who gets which channels and @groups, by role, schedule and batch. Test mode has
 * its own rules, which apply only to test accounts. Admin only, like the rest of the Slack page.
 */
export default function SlackRules() {
  const { commands, notify, testMode } = useDashboard();
  const query = useInternQuery("slack.rules.list", {});
  // Only for the lock on private channels here; the editor uses the same request.
  const targets = useInternQuery("slack.targets", {});
  const data = query.data;
  const rules = data?.rules || NO_ROWS;
  const limit = data?.limit ?? 50;
  const full = rules.length >= limit;
  const privateIds = useMemo(() => new Set((targets.data?.channels || NO_ROWS).filter((channel) => channel.isPrivate).map((channel) => channel.id)), [targets.data]);
  const [editing, setEditing] = useState(null); // "new", or the rule being edited
  const [deleting, setDeleting] = useState(null);
  const [switching, setSwitching] = useState(""); // the rule being turned on or off

  async function toggle(rule) {
    if (switching) return;
    setSwitching(rule.id);
    try {
      const result = await commands.saveSlackRule(ruleInput(rule, { enabled: !rule.enabled }));
      if (!result.ok) { notify(`${slackErrorText(result, rule.enabled ? "Couldn’t turn the rule off." : "Couldn’t turn the rule on.")}${staleTargetsHint(rule, data?.userGroupsAvailable !== false)}`); return; }
      notify(rule.enabled
        ? `Turned off “${rule.name}”. The portal takes out the people it added through this rule; anyone who was already there stays.`
        : `Turned on “${rule.name}”. Interns who match are added once they’re in Slack, within a couple of minutes.`);
    } finally {
      setSwitching("");
    }
  }

  return (
    <>
      <Panel aria-busy={query.loading || query.refreshing}>
        <div className={styles.panelHead}>
          <h2><ListChecks size={18} aria-hidden="true" /> Access rules</h2>
          <Button onClick={() => setEditing("new")} disabled={!data || full} title={full ? `There can be at most ${limit} access rules. Delete one to add another.` : undefined}>
            <Plus size={15} /> New rule
          </Button>
        </div>
        <p className={styles.hint}>
          Rules say who gets which channels and @groups, by role, schedule and batch. {HOW_IT_WORKS.join(" ")}
          {testMode ? " Test mode: these rules are kept apart from the real ones and apply only to test accounts." : ""}
        </p>
        <QueryStatus query={query} label="access rules" />
        {data && !rules.length ? (
          <div className={styles.emptyRules}>
            <ListChecks size={28} aria-hidden="true" />
            <h3>No access rules yet</h3>
            <p>Make a rule to put interns in channels and @groups by batch, schedule and role, for example every intern in #interns, or full-time engineers in #engineering.</p>
            <Button onClick={() => setEditing("new")}><Plus size={15} /> New rule</Button>
          </div>
        ) : rules.length > 0 && (
          <ul className={styles.rules}>
            {rules.map((rule) => (
              <RuleCard
                key={rule.id}
                rule={rule}
                options={data.options}
                privateIds={privateIds}
                switching={switching === rule.id}
                locked={Boolean(switching)}
                onToggle={toggle}
                onEdit={setEditing}
                onDelete={setDeleting}
              />
            ))}
          </ul>
        )}
        {full && <p className={styles.footNote}>That’s the most rules there can be ({limit}). Delete one to add another.</p>}
      </Panel>
      {editing && (
        <RuleDialog
          rule={editing === "new" ? null : editing}
          options={data?.options}
          groupsAvailable={data ? data.userGroupsAvailable !== false : true}
          onClose={() => setEditing(null)}
        />
      )}
      {deleting && <DeleteRuleDialog rule={deleting} privateIds={privateIds} onClose={() => setDeleting(null)} />}
    </>
  );
}

function RuleCard({ rule, options, privateIds, switching, locked, onToggle, onEdit, onDelete }) {
  const titleId = useId();
  const problems = [...rule.channels.map((target) => ({ ...target, kind: "channel" })), ...rule.userGroups.map((target) => ({ ...target, kind: "usergroup" }))].filter((target) => target.problem);
  const matches = Number(rule.matches) || 0;
  return (
    <li className={styles.rule} data-enabled={rule.enabled} aria-labelledby={titleId} aria-busy={switching}>
      <div className={styles.ruleHead}>
        <div className={styles.ruleTitle}>
          <h3 id={titleId}>{rule.name}</h3>
          <p><Users size={13} aria-hidden="true" /> {slackAudienceText(rule.audience, options)}</p>
        </div>
        <div className={styles.ruleSwitch}>
          <span aria-hidden="true">{rule.enabled ? "On" : "Off"}</span>
          <button
            type="button"
            role="switch"
            aria-checked={rule.enabled}
            aria-label={`Use the rule “${rule.name}”`}
            title={rule.enabled ? "Turn off: the portal takes out the people it added through this rule" : "Turn on: interns who match are added"}
            className={`${settings.switch} ${styles.switch}`}
            disabled={locked}
            onClick={() => void onToggle(rule)}
          >
            <span />
          </button>
        </div>
      </div>
      <div className={styles.chips} aria-label="Channels and user groups">
        {rule.channels.map((channel) => <SlackTargetChip key={channel.id} target={channel} kind="channel" isPrivate={privateIds.has(channel.id)} />)}
        {rule.userGroups.map((group) => <SlackTargetChip key={group.id} target={group} kind="usergroup" />)}
      </div>
      {problems.length > 0 && (
        <ul className={styles.problemList}>
          {problems.map((target) => (
            <li key={`${target.kind}:${target.id}`}>
              <CircleAlert size={13} aria-hidden="true" />
              <span><strong>{slackTargetLabel(target.kind, target.name)}:</strong> {target.problem}</span>
            </li>
          ))}
        </ul>
      )}
      {rule.batchChannels && <span className={styles.tag} title="Made with this batch’s Slack channels. Deleting it stops interns of the batch being added to the channel.">Batch channels · {rule.batchChannels}</span>}
      {rule.keepAfterEnd && <span className={styles.tag}>Kept after the internship</span>}
      <div className={styles.ruleFoot}>
        <small>
          <b>{matches.toLocaleString("en-US")}</b> {matches === 1 ? "intern matches" : "interns match"} · <b>{(Number(rule.inSlack) || 0).toLocaleString("en-US")}</b> in Slack
          {rule.updatedOn && <span className={styles.ruleChanged}>Changed {slackAgo(rule.updatedOn)}{rule.updatedByName ? ` by ${rule.updatedByName}` : ""}</span>}
        </small>
        <div className={styles.ruleActions}>
          <Button variant="ghost" onClick={() => onEdit(rule)} disabled={locked}><Pencil size={14} /> Edit</Button>
          <Button variant="ghost" onClick={() => onDelete(rule)} disabled={locked}><Trash2 size={14} /> Delete</Button>
        </div>
      </div>
    </li>
  );
}

/** Toggle chips for a list of choices where none chosen means everyone ("All roles"). */
function ChoiceChips({ legend, allLabel, choices, chosen, onChange, disabled }) {
  const toggle = (id) => onChange(chosen.includes(id) ? chosen.filter((value) => value !== id) : [...chosen, id]);
  return (
    <fieldset className={styles.choiceGroup} disabled={disabled}>
      <legend>{legend}</legend>
      <div className={styles.toggleChips}>
        <button type="button" aria-pressed={!chosen.length} onClick={() => onChange([])}>{allLabel}</button>
        {choices.map((choice) => (
          <button type="button" key={choice.id} aria-pressed={chosen.includes(choice.id)} onClick={() => toggle(choice.id)} title={choice.title}>{choice.label}</button>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * A checkbox list of channels or user groups with an optional search. `items` are
 * `{ id, label, detail, isPrivate, blocked, search }`; a blocked one can only be unticked.
 */
function TargetPicker({ legend, noun, items, chosen, onChange, empty, disabled }) {
  const [search, setSearch] = useState("");
  const term = search.trim().toLowerCase();
  const shown = term ? items.filter((item) => item.search.includes(term)) : items;
  const toggle = (id) => onChange(chosen.includes(id) ? chosen.filter((value) => value !== id) : [...chosen, id]);
  return (
    <fieldset className={styles.choiceGroup} disabled={disabled}>
      <legend>{legend}{chosen.length > 0 && <small> · {chosen.length} chosen</small>}</legend>
      {items.length > SEARCH_FROM && (
        <div className={styles.pickSearch}>
          <SearchBox value={search} onChange={setSearch} placeholder={`Search ${noun}…`} />
        </div>
      )}
      {!items.length ? <p className={styles.pickNote}>{empty}</p> : !shown.length ? <p className={styles.pickNote}>No {noun} match “{search.trim()}”.</p> : (
        <ul className={styles.pickList} aria-label={legend}>
          {shown.map((item) => {
            const checked = chosen.includes(item.id);
            return (
              <li key={item.id}>
                <label className={styles.pick} data-selected={checked} data-disabled={item.blocked && !checked ? "true" : undefined}>
                  <input type="checkbox" checked={checked} disabled={item.blocked && !checked} onChange={() => toggle(item.id)} />
                  <span>
                    <strong>{item.label}{item.isPrivate && <Lock size={12} aria-hidden="true" />}</strong>
                    {item.detail && <small data-warning={item.warning ? "true" : undefined}>{item.detail}</small>}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
    </fieldset>
  );
}

/** "Used by “Every intern”": the other rules that use a channel or group. */
const usedByText = (names, ruleName) => {
  const others = (names || []).filter((name) => name !== ruleName);
  return others.length ? `Used by ${others.map((name) => `“${name}”`).join(", ")}` : "";
};

function RuleDialog({ rule, options, groupsAvailable, onClose }) {
  const { commands, notify } = useDashboard();
  const { batch: topBatch } = useBatchScope();
  const targets = useInternQuery("slack.targets", {});
  const [form, setForm] = useState(() => ({
    name: rule?.name || "",
    programIds: [...(rule?.audience?.programIds || [])],
    schedule: rule?.audience?.schedules?.length === 1 ? rule.audience.schedules[0] : "all",
    // A new rule starts aimed at the top-bar batch.
    batches: rule ? [...(rule.audience?.batches || [])] : topBatch && topBatch !== ALL_BATCHES ? [topBatch] : [],
    channelIds: (rule?.channels || []).map((channel) => channel.id),
    userGroupIds: (rule?.userGroups || []).map((group) => group.id),
    keepAfterEnd: rule?.keepAfterEnd === true,
    enabled: rule ? rule.enabled !== false : true,
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (field) => (value) => { setForm((current) => ({ ...current, [field]: value })); setError(""); };

  const programs = options?.programs || NO_ROWS;
  const batches = options?.batches || NO_ROWS;
  const schedules = options?.schedules?.length ? options.schedules : SCHEDULES;
  const roleChoices = [
    ...programs.map((program) => ({ id: program.id, label: program.name })),
    // A role the rule names that no longer exists, so it can be taken off.
    ...form.programIds.filter((id) => !programs.some((program) => program.id === id)).map((id) => ({ id, label: id, title: "This role no longer exists" })),
  ];
  const batchChoices = [...batches, ...form.batches.filter((name) => !batches.includes(name))].map((name) => ({ id: name, label: name }));

  const loaded = Boolean(targets.data);
  const channelItems = useMemo(() => {
    const list = (targets.data?.channels || NO_ROWS).filter((channel) => !channel.isGeneral).map((channel) => {
      const blocked = channel.isPrivate && !channel.botIsMember;
      const parts = [channel.isPrivate ? "Private" : "Public", channel.memberCount != null ? slackCount(channel.memberCount, "member") : "", blocked ? "Invite @Olentra Portal to it in Slack first" : usedByText(channel.usedBy, rule?.name)];
      return { id: channel.id, label: `#${channel.name}`, isPrivate: channel.isPrivate, blocked, warning: blocked, detail: parts.filter(Boolean).join(" · "), search: channel.name.toLowerCase() };
    });
    // Channels on the rule that Slack doesn't list any more, so they can be unticked.
    const missing = loaded ? (rule?.channels || NO_ROWS).filter((channel) => !list.some((item) => item.id === channel.id)).map((channel) => ({
      id: channel.id, label: slackTargetLabel("channel", channel.name), blocked: true, warning: true, detail: channel.problem || "Slack doesn’t list this channel any more.", search: String(channel.name).toLowerCase(),
    })) : [];
    return [...missing, ...list];
  }, [targets.data, loaded, rule]);
  const groupItems = useMemo(() => {
    const list = (targets.data?.userGroups || NO_ROWS).map((group) => ({
      id: group.id, label: `@${group.handle}`, detail: [group.name, slackCount(group.members, "member"), usedByText(group.usedBy, rule?.name)].filter(Boolean).join(" · "), search: `${group.handle} ${group.name}`.toLowerCase(),
    }));
    const missing = loaded ? (rule?.userGroups || NO_ROWS).filter((group) => !list.some((item) => item.id === group.id)).map((group) => ({
      id: group.id, label: slackTargetLabel("usergroup", group.name), blocked: true, warning: true, detail: group.problem || "Slack doesn’t list this user group any more.", search: String(group.name).toLowerCase(),
    })) : [];
    return [...missing, ...list];
  }, [targets.data, loaded, rule]);
  const groupsOn = groupsAvailable && targets.data?.userGroupsAvailable !== false;
  // Without user groups on the plan, the server refuses a rule that has any, so saving drops them.
  const droppedGroups = groupsOn ? NO_ROWS : (rule?.userGroups || NO_ROWS).filter((group) => form.userGroupIds.includes(group.id));

  async function save() {
    if (busy) return;
    const name = form.name.trim();
    const userGroupIds = groupsOn ? form.userGroupIds : [];
    if (!name) { setError("Give the rule a name."); return; }
    if (!form.channelIds.length && !userGroupIds.length) { setError("Choose at least one channel or user group."); return; }
    setBusy(true);
    setError("");
    try {
      const result = await commands.saveSlackRule({
        ...(rule ? { id: rule.id } : {}),
        name,
        audience: { programIds: form.programIds, schedules: form.schedule === "all" ? [] : [form.schedule], batches: form.batches },
        channelIds: form.channelIds,
        userGroupIds,
        keepAfterEnd: form.keepAfterEnd,
        enabled: form.enabled,
      });
      if (!result.ok) { setError(slackErrorText(result, "Couldn’t save the rule.")); return; }
      const saved = result.data?.name || name;
      notify(!form.enabled ? `Saved “${saved}”. It’s off, so nobody is added through it.`
        : rule ? `Saved “${saved}”. The changes reach Slack within a couple of minutes.`
        : `Created “${saved}”. Interns who match are added once they’re in Slack, within a couple of minutes.`);
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onOpenChange={(open) => { if (!open && !busy) onClose(); }}
      title={rule ? `Edit “${rule.name}”` : "New access rule"}
      description="Interns who match the rule get its channels and @groups."
      className={styles.ruleModal}
    >
      <div className={styles.howItWorks}>
        <Info size={15} aria-hidden="true" />
        <ul aria-label="How access rules work">
          {HOW_IT_WORKS.map((line) => <li key={line}>{line}</li>)}
        </ul>
      </div>
      <div className={styles.form}>
        <label className={common.field}>
          Name
          <input value={form.name} maxLength={80} placeholder="For example: Full-time engineers" onChange={(event) => set("name")(event.target.value)} disabled={busy} />
        </label>

        <section className={styles.formSection}>
          <h3>Who it’s for</h3>
          {/* Widest first, like the rest of the dashboard: batch, then schedule, then role. */}
          <ChoiceChips legend="Batches" allLabel="All batches" choices={batchChoices} chosen={form.batches} onChange={set("batches")} disabled={busy} />
          <fieldset className={styles.choiceGroup} disabled={busy}>
            <legend>Schedule</legend>
            <div className={styles.toggleChips} role="radiogroup" aria-label="Schedule">
              {[{ id: "all", label: "Full-time & Part-time" }, ...schedules.map((entry) => ({ id: entry.id, label: `${entry.label} only` }))].map((entry) => (
                <button type="button" key={entry.id} role="radio" aria-checked={form.schedule === entry.id} aria-pressed={form.schedule === entry.id} onClick={() => set("schedule")(entry.id)}>{entry.label}</button>
              ))}
            </div>
          </fieldset>
          <ChoiceChips legend="Roles" allLabel="All roles" choices={roleChoices} chosen={form.programIds} onChange={set("programIds")} disabled={busy} />
        </section>

        <section className={styles.formSection}>
          <h3>What they get</h3>
          <QueryStatus query={targets} label="channels and groups" compact />
          {loaded && (
            <TargetPicker
              legend="Channels"
              noun="channels"
              items={channelItems}
              chosen={form.channelIds}
              onChange={set("channelIds")}
              empty="No channels yet. Create one on the Channels & groups tab, or refresh the list from Slack there."
              disabled={busy}
            />
          )}
          {loaded && <p className={styles.fieldNote}>The general channel isn’t listed: everyone is in it already. A private channel shows up once you invite @Olentra Portal to it in Slack. To make a new channel or group, use the Channels & groups tab.</p>}
          {loaded && (groupsOn ? (
            <TargetPicker
              legend="User groups"
              noun="user groups"
              items={groupItems}
              chosen={form.userGroupIds}
              onChange={set("userGroupIds")}
              empty="No user groups yet. Create one on the Channels & groups tab."
              disabled={busy}
            />
          ) : (
            <p className={styles.planNote}>
              <CircleAlert size={14} aria-hidden="true" />
              <span>
                User groups need a paid Slack plan, so they’re off. Channels still work.
                {droppedGroups.length > 0 && ` This rule also lists ${droppedGroups.map((group) => slackTargetLabel("usergroup", group.name)).join(", ")}; saving takes ${droppedGroups.length === 1 ? "it" : "them"} off the rule.`}
              </span>
            </p>
          ))}
        </section>

        <div>
          <SlackSwitchRow
            label="Keep them in these after their internship ends"
            help="For alumni channels: the portal doesn’t take people out of these when their internship ends, and adds interns who match even after it has ended."
            checked={form.keepAfterEnd}
            onChange={set("keepAfterEnd")}
            disabled={busy}
          />
          <SlackSwitchRow
            label="Use this rule"
            help="When it’s off, nobody is added through it, and the portal takes out the people it added through it."
            checked={form.enabled}
            onChange={set("enabled")}
            disabled={busy}
          />
        </div>
        {error && <p className={`${common.error} ${styles.formError}`} role="alert">{error}</p>}
      </div>
      <div className={quidlo.dialogActions}>
        <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button onClick={() => void save()} disabled={busy || !loaded}>{busy ? "Saving…" : rule ? "Save rule" : "Create rule"}</Button>
      </div>
    </Modal>
  );
}

function DeleteRuleDialog({ rule, privateIds, onClose }) {
  const { commands, notify } = useDashboard();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inSlack = Number(rule.inSlack) || 0;

  async function remove() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await commands.deleteSlackRule(rule.id);
      if (!result.ok) { setError(slackErrorText(result, "Couldn’t delete the rule.")); return; }
      notify(`Deleted “${rule.name}”. The portal takes out the people it added through it within a couple of minutes.`);
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onOpenChange={(open) => { if (!open && !busy) onClose(); }}
      title={`Delete the rule “${rule.name}”?`}
      description="The portal takes out the people it added through this rule. People who were already in these channels and groups stay."
    >
      <div className={`${styles.chips} ${styles.dialogChips}`}>
        {rule.channels.map((channel) => <SlackTargetChip key={channel.id} target={channel} kind="channel" isPrivate={privateIds.has(channel.id)} />)}
        {rule.userGroups.map((group) => <SlackTargetChip key={group.id} target={group} kind="usergroup" />)}
      </div>
      <p className={styles.pickNote}>
        {rule.enabled && inSlack ? `${slackCount(inSlack, "intern")} in Slack ${inSlack === 1 ? "matches" : "match"} it now. ` : ""}
        Anyone another rule includes, or an admin added by hand, stays where they are.
      </p>
      {error && <p className={common.error} role="alert">{error}</p>}
      <div className={quidlo.dialogActions}>
        <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="danger" onClick={() => void remove()} disabled={busy}><Trash2 size={15} /> {busy ? "Deleting…" : "Delete rule"}</Button>
      </div>
    </Modal>
  );
}
