"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ArrowLeft, DoorOpen, Hand, Hash, Lock, MessageSquare, Save, Send, X } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery, useInternSearch } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Button, EmptyState, Modal, Panel, SearchBox } from "./DashboardUI";
import { SlackSwitchRow } from "./SlackParts";
import { useBatchScope } from "./BatchScope";
import { ALL_BATCHES, batchParams } from "@/lib/intern/batch-scope.mjs";
import {
  SLACK_MESSAGE_MAX, SLACK_MESSAGE_MAX_RECIPIENTS, SLACK_RECIPIENT_REASONS, SLACK_RECIPIENT_STATUS_LABELS, SLACK_STATUS_LABELS, slackCanMessage, slackCount, slackDateTime,
  slackErrorText, slackFillMessage, slackMessageCountsText, slackMessageProblem, slackMessageSentText, slackMessageState,
} from "@/lib/intern/slack-status.mjs";
import common from "./pages.module.css";
import quidlo from "./quidlo.module.css";
import styles from "./slack.module.css";

const NO_ROWS = [];
/** A sending message is read again this often until it's done. */
const POLL_MS = 3000;
/** Who the welcome and farewell previews are written for. */
const SAMPLE = { name: "Asha Rao", channels: ["#interns", "#help-desk"] };

const AUTO = {
  welcome: {
    title: "Welcome message",
    icon: Hand,
    switchLabel: "Send the welcome message",
    who: "Sent once, as a direct message from the Slack app, to each intern whose Slack account is linked after you switch this on: when they join Slack with their application email, or when you link their account by hand. People who are already in Slack when you switch it on don’t get it.",
    placeholders: "{firstName} and {fullName} become their name, and {channels} lists the channels the portal added them to.",
    label: "welcome message",
  },
  farewell: {
    title: "Farewell message",
    icon: DoorOpen,
    switchLabel: "Send the farewell message",
    who: "Sent once, as a direct message from the Slack app, to each intern who stops interning after you switch this on (marked Completed or Dropped, or they withdrew) while their Slack account is still active. Interns who had already finished don’t get it.",
    placeholders: "{firstName} and {fullName} become their name. {channels} reads “your team’s channels” here, because they’re on their way out.",
    label: "farewell message",
  },
};

/** "On since 3 Dec, 10:42 am" or "Off". */
function sinceText(part) {
  if (!part?.enabled) return "Off";
  return part.since ? `On since ${slackDateTime(part.since)}` : "On";
}

/** Keeps reading a query while `active`, every few seconds. */
function usePolling(query, active) {
  const refresh = query.refresh;
  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(() => { void refresh(); }, POLL_MS);
    return () => clearInterval(timer);
  }, [active, refresh]);
}

/**
 * Messages from the Slack app: the welcome and farewell messages it sends by itself, a message an
 * admin sends to chosen interns or posts in a channel, and how the latest ones went.
 */
export default function SlackMessages({ enabled }) {
  const query = useInternQuery("slack.messages", {});
  const data = query.data;
  const recent = data?.recent || NO_ROWS;
  const [composing, setComposing] = useState(false);
  const [viewing, setViewing] = useState(null); // the message whose recipients are open
  usePolling(query, recent.some((message) => message.status === "sending"));

  return (
    <>
      <div className={styles.tabHead}>
        <p className={styles.readLine}>Messages come from the Slack app, @Olentra Portal: a direct message to each person, or a post in a channel.</p>
        <div className={styles.tabActions}>
          <Button onClick={() => setComposing(true)} disabled={!enabled} title={enabled ? undefined : "Connect Slack first"}>
            <MessageSquare size={15} /> New message
          </Button>
        </div>
      </div>
      <QueryStatus query={query} label="Slack messages" />
      <div className={styles.stack}>
        {data && (
          <div className={styles.messageCards}>
            {["welcome", "farewell"].map((kind) => (
              <AutoMessageCard
                // Starts again from the saved values after every save.
                key={`${kind}-${data[kind]?.since || "off"}-${data[kind]?.text}`}
                kind={kind}
                saved={data[kind]}
                other={data[kind === "welcome" ? "farewell" : "welcome"]}
              />
            ))}
          </div>
        )}
        <Panel aria-busy={query.refreshing}>
          <div className={styles.panelHead}>
            <h2><Send size={18} aria-hidden="true" /> Recent messages</h2>
          </div>
          <p className={styles.hint}>The 20 newest messages sent from here. Each is kept for 90 days.</p>
          {data && !recent.length ? (
            <EmptyState title="No messages yet" description="Messages you send to interns or post in a channel show up here, with who got them." />
          ) : recent.length > 0 && (
            <ul className={styles.messageList}>
              {recent.map((message) => <MessageRow key={message.id} message={message} onOpen={() => setViewing(message)} />)}
            </ul>
          )}
        </Panel>
      </div>
      {composing && (
        <SlackMessageDialog
          enabled={enabled}
          onClose={() => setComposing(false)}
          onSent={(message) => { setComposing(false); setViewing(message); }}
        />
      )}
      {viewing && <SlackMessageStatusDialog message={viewing} onClose={() => setViewing(null)} />}
    </>
  );
}

function MessageRow({ message, onOpen }) {
  const state = slackMessageState(message);
  return (
    <li className={styles.messageRow}>
      <div className={styles.messageMain}>
        <strong>{message.kind === "channel" ? <><Hash size={13} aria-hidden="true" /> Post in {message.channel?.replace(/^#/, "") || "a channel"}</> : <><MessageSquare size={13} aria-hidden="true" /> To {slackCount((message.counts?.sent || 0) + (message.counts?.failed || 0) + (message.counts?.pending || 0) + (message.counts?.skipped || 0), "person", "people")}</>}</strong>
        <p className={styles.messageText}>{message.text}</p>
        <small>{[message.createdByName ? `By ${message.createdByName}` : "", slackDateTime(message.createdOn)].filter(Boolean).join(" · ")}</small>
      </div>
      <div className={styles.messageSide}>
        <span className={styles.linkStatus} data-tone={state.tone}>{state.label}</span>
        <small>{slackMessageCountsText(message)}</small>
        <button type="button" className={styles.textButton} onClick={onOpen}>{message.kind === "channel" ? "Details" : "Who got it"}</button>
      </div>
    </li>
  );
}

/**
 * The welcome or farewell message: on or off, and its text. The server saves both at once, so the
 * other one is sent as it was saved (its text left out, so it stays as it is).
 */
function AutoMessageCard({ kind, saved, other }) {
  const { commands, notify } = useDashboard();
  const textId = useId();
  const copy = AUTO[kind];
  const Icon = copy.icon;
  const [enabled, setEnabled] = useState(Boolean(saved?.enabled));
  const [text, setText] = useState(saved?.text || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const dirty = enabled !== Boolean(saved?.enabled) || text.trim() !== (saved?.text || "").trim();
  const length = text.trim().length;

  async function save() {
    if (busy) return;
    const problem = slackMessageProblem(text, { label: copy.label });
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError("");
    try {
      const otherKind = kind === "welcome" ? "farewell" : "welcome";
      const result = await commands.saveSlackMessages({ [kind]: { enabled, text: text.trim() }, [otherKind]: { enabled: Boolean(other?.enabled) } });
      if (!result.ok) { setError(slackErrorText(result, `Couldn’t save the ${copy.label}.`)); return; }
      const switched = enabled !== Boolean(saved?.enabled);
      notify(switched
        ? (enabled ? `The ${copy.label} is on. ${kind === "welcome" ? "Interns linked to Slack from now on get it." : "Interns who stop interning from now on get it."}` : `The ${copy.label} is off.`)
        : `Saved the ${copy.label}.`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel className={styles.messageCard} aria-busy={busy}>
      <div className={styles.panelHead}>
        <h2><Icon size={18} aria-hidden="true" /> {copy.title}</h2>
        <span className={styles.linkStatus} data-tone={saved?.enabled ? "ok" : "off"}>{sinceText(saved)}</span>
      </div>
      <p className={styles.hint}>{copy.who}</p>
      <SlackSwitchRow label={copy.switchLabel} checked={enabled} onChange={(next) => { setEnabled(next); setError(""); }} disabled={busy} />
      <label className={`${common.field} ${styles.messageField}`} htmlFor={textId}>
        <span className={styles.fieldTop}>Message <small className={styles.counter} data-over={length > SLACK_MESSAGE_MAX}>{length.toLocaleString("en-US")} / {SLACK_MESSAGE_MAX.toLocaleString("en-US")}</small></span>
        <textarea id={textId} rows={4} value={text} onChange={(event) => { setText(event.target.value); setError(""); }} disabled={busy} />
      </label>
      <p className={styles.fieldNote}>{copy.placeholders}</p>
      <Preview label={`How it reads for ${SAMPLE.name}`} text={slackFillMessage(text, kind === "welcome" ? SAMPLE : { name: SAMPLE.name })} />
      {error && <p className={`${common.error} ${styles.formError}`} role="alert">{error}</p>}
      <div className={styles.inviteFoot}>
        <small className={styles.readLine}>{saved?.enabled ? "Changes apply to the next one sent." : "Nothing is sent while this is off."}</small>
        <Button onClick={() => void save()} disabled={busy || !dirty}><Save size={15} /> {busy ? "Saving…" : "Save"}</Button>
      </div>
    </Panel>
  );
}

function Preview({ label, text }) {
  return (
    <div className={styles.preview}>
      <small>{label}</small>
      <p>{text.trim() || "Nothing to show yet."}</p>
    </div>
  );
}

/**
 * Writes a message to chosen interns (a direct message each) or a post in one channel, then asks to
 * confirm. `initialRecipients` are `slack.list` rows (from the Interns tab); only people with an
 * active Slack account can be chosen. `onSent` gets the new message (with its recipients).
 */
export function SlackMessageDialog({ initialRecipients = NO_ROWS, enabled, onClose, onSent }) {
  const { commands, notify } = useDashboard();
  const { batch } = useBatchScope();
  const inBatch = batch === ALL_BATCHES ? "" : batch;
  const textId = useId(), channelId = useId(), textRef = useRef(null);
  const [mode, setMode] = useState("people");
  const [recipients, setRecipients] = useState(() => new Map(initialRecipients.filter(slackCanMessage).slice(0, SLACK_MESSAGE_MAX_RECIPIENTS).map((row) => [row.applicationId, row])));
  const [channel, setChannel] = useState("");
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  const term = useInternSearch(search).trim();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // Everyone in Slack from the top-bar batch, interning or not: the list filters one status at a time, so take a full page and keep those.
  const people = useInternQuery("slack.list", { ...batchParams(batch), ...(term ? { search: term } : {}), pageSize: 100 }, { enabled: mode === "people" });
  const options = (people.data?.items || NO_ROWS).filter(slackCanMessage);
  const targets = useInternQuery("slack.targets", {}, { enabled: mode === "channel" });
  const channels = targets.data?.channels || NO_ROWS;
  const chosenChannel = channels.find((entry) => entry.id === channel) || null;
  const chosen = [...recipients.values()];
  const first = chosen[0] || null;
  // The first person's channels, for {channels} in the preview (the same list the server fills in).
  const firstAccess = useInternQuery("slack.access", { applicationId: first?.applicationId || "" }, { enabled: mode === "people" && Boolean(first) && text.includes("{channels}") });
  const firstChannels = (firstAccess.data?.items || NO_ROWS).filter((item) => item.kind === "channel" && item.status === "in").map((item) => item.name).sort();

  const length = text.trim().length;
  const problem = slackMessageProblem(text, { channel: mode === "channel" });
  const full = recipients.size >= SLACK_MESSAGE_MAX_RECIPIENTS;
  const ready = !problem && (mode === "people" ? recipients.size > 0 : Boolean(chosenChannel));

  function toggle(row) {
    setRecipients((current) => {
      const next = new Map(current);
      if (next.has(row.applicationId)) next.delete(row.applicationId);
      else if (next.size < SLACK_MESSAGE_MAX_RECIPIENTS) next.set(row.applicationId, row);
      return next;
    });
    setError("");
  }
  function addShown() {
    setRecipients((current) => {
      const next = new Map(current);
      for (const row of options) if (next.size < SLACK_MESSAGE_MAX_RECIPIENTS) next.set(row.applicationId, row);
      return next;
    });
  }
  /** Puts {placeholder} where the cursor is. */
  function insert(name) {
    const field = textRef.current, token = `{${name}}`;
    const start = field?.selectionStart ?? text.length, end = field?.selectionEnd ?? text.length;
    setText(text.slice(0, start) + token + text.slice(end));
    requestAnimationFrame(() => { field?.focus(); field?.setSelectionRange(start + token.length, start + token.length); });
  }

  async function send() {
    if (busy || !ready) return;
    setBusy(true);
    setError("");
    try {
      const result = await commands.sendSlackMessage(mode === "channel" ? { channelId: chosenChannel.id, text: text.trim() } : { applicationIds: chosen.map((row) => row.applicationId), text: text.trim() });
      if (!result.ok) { setError(slackErrorText(result, "Couldn’t send the message.")); setConfirming(false); return; }
      notify(slackMessageSentText(result.data));
      onSent?.(result.data);
    } finally {
      setBusy(false);
    }
  }

  const previewText = mode === "channel" ? text : slackFillMessage(text, { name: first?.name || "", channels: firstChannels });
  const audience = mode === "channel" ? (chosenChannel ? `#${chosenChannel.name}` : "a channel") : slackCount(recipients.size, "person", "people");

  return (
    <Modal
      open
      onOpenChange={(open) => { if (!open && !busy) onClose(); }}
      title={confirming ? (mode === "channel" ? `Post this in ${audience}?` : `Send this to ${audience}?`) : "New Slack message"}
      description={confirming
        ? (mode === "channel" ? "The Slack app posts it in the channel within a few seconds. Everyone in the channel sees it." : "Each person gets it as a direct message from the Slack app within a few seconds, with their own name filled in.")
        : "Send a direct message to chosen interns, or post in a channel. It comes from the Slack app, @Olentra Portal."}
      className={styles.composeModal}
    >
      {confirming ? (
        <>
          {mode === "people" && (
            <ul className={quidlo.names}>
              {chosen.slice(0, 8).map((row) => <li key={row.applicationId}>{row.name || row.email}{row.status !== "in_slack" ? ` · ${SLACK_STATUS_LABELS[row.status] || ""}` : ""}</li>)}
              {chosen.length > 8 && <li>and {chosen.length - 8} more</li>}
            </ul>
          )}
          <Preview label={mode === "channel" ? `In ${audience}` : `How it reads for ${first?.name || "the first person"}`} text={previewText} />
          <p className={styles.pickNote}>It can’t be taken back from the portal once it’s sent.</p>
          {error && <p className={`${common.error} ${styles.formError}`} role="alert">{error}</p>}
          <div className={quidlo.dialogActions}>
            <Button variant="ghost" onClick={() => setConfirming(false)} disabled={busy}><ArrowLeft size={15} /> Back</Button>
            <Button onClick={() => void send()} disabled={busy || !enabled}><Send size={15} /> {busy ? "Sending…" : mode === "channel" ? "Post" : `Send to ${audience}`}</Button>
          </div>
        </>
      ) : (
        <>
          <div className={styles.form}>
            <div className={styles.segmented} role="group" aria-label="Send to">
              <button type="button" aria-pressed={mode === "people"} onClick={() => { setMode("people"); setError(""); }}>People</button>
              <button type="button" aria-pressed={mode === "channel"} onClick={() => { setMode("channel"); setError(""); }}>A channel</button>
            </div>
            {mode === "people" ? (
              <fieldset className={styles.choiceGroup}>
                <legend>People <small>(only {inBatch ? `${inBatch} ` : ""}interns in Slack can be chosen; at most {SLACK_MESSAGE_MAX_RECIPIENTS})</small></legend>
                {chosen.length > 0 && (
                  <div className={styles.recipientChips}>
                    {chosen.slice(0, 30).map((row) => (
                      <span key={row.applicationId} className={styles.chip}>
                        {row.name || row.email}
                        <button type="button" className={styles.chipRemove} aria-label={`Remove ${row.name || row.email}`} onClick={() => toggle(row)}><X size={11} /></button>
                      </span>
                    ))}
                    {chosen.length > 30 && <span className={styles.chip}>and {chosen.length - 30} more</span>}
                    <button type="button" className={styles.textButton} onClick={() => setRecipients(new Map())}>Clear</button>
                  </div>
                )}
                <div className={styles.pickSearch}>
                  <SearchBox value={search} onChange={setSearch} placeholder="Search name, email or role…" />
                </div>
                <QueryStatus query={people} label="interns in Slack" compact />
                {people.data && !options.length ? (
                  <p className={styles.pickNote}>{term ? `Nobody in Slack${inBatch ? ` from ${inBatch}` : ""} matches “${term}”.` : `No ${inBatch ? `${inBatch} ` : ""}intern is in Slack yet.`}</p>
                ) : options.length > 0 && (
                  <ul className={styles.pickList}>
                    {options.map((row) => {
                      const checked = recipients.has(row.applicationId);
                      return (
                        <li key={row.applicationId}>
                          <label className={styles.pick} data-selected={checked} data-disabled={!checked && full ? "true" : undefined}>
                            <input type="checkbox" checked={checked} disabled={!checked && full} onChange={() => toggle(row)} />
                            <span>
                              <strong>{row.name || row.email}</strong>
                              <small>{[row.slack?.name ? `@${row.slack.name}` : "", row.program, row.status !== "in_slack" ? SLACK_STATUS_LABELS[row.status] : ""].filter(Boolean).join(" · ")}</small>
                            </span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {options.length > 1 && !full && <button type="button" className={styles.textButton} onClick={addShown}>Add everyone shown ({options.length})</button>}
              </fieldset>
            ) : (
              <label className={common.field} htmlFor={channelId}>
                Channel
                <select id={channelId} value={channel} onChange={(event) => { setChannel(event.target.value); setError(""); }}>
                  <option value="">Choose a channel…</option>
                  {channels.map((entry) => {
                    const blocked = entry.isPrivate && !entry.botIsMember;
                    return <option key={entry.id} value={entry.id} disabled={blocked}>{`#${entry.name}${entry.isPrivate ? " (private)" : ""}${blocked ? ": invite @Olentra Portal first" : ""}`}</option>;
                  })}
                </select>
                <QueryStatus query={targets} label="channels" compact />
              </label>
            )}
            {mode === "channel" && chosenChannel?.isPrivate && <p className={styles.fieldNote}><Lock size={11} aria-hidden="true" /> A private channel: only its members see the post.</p>}
            <label className={`${common.field} ${styles.messageField}`} htmlFor={textId}>
              <span className={styles.fieldTop}>Message <small className={styles.counter} data-over={length > SLACK_MESSAGE_MAX}>{length.toLocaleString("en-US")} / {SLACK_MESSAGE_MAX.toLocaleString("en-US")}</small></span>
              <textarea ref={textRef} id={textId} rows={5} value={text} placeholder={mode === "channel" ? "What should the channel know?" : "Hi {firstName}, …"} onChange={(event) => { setText(event.target.value); setError(""); }} disabled={busy} />
            </label>
            {mode === "people" ? (
              <div className={styles.placeholderBar}>
                <span>Insert</span>
                <div className={styles.toggleChips}>
                  {["firstName", "fullName", "channels"].map((name) => <button key={name} type="button" onClick={() => insert(name)}>{`{${name}}`}</button>)}
                </div>
                <small>Each person sees their own name, and {"{channels}"} lists the channels the portal added them to.</small>
              </div>
            ) : (
              <p className={styles.fieldNote}>The text is posted exactly as typed. {"{firstName}"}, {"{fullName}"} and {"{channels}"} only work in messages to people.</p>
            )}
            {text.trim() && (mode === "channel" ? chosenChannel : first) && (
              <Preview label={mode === "channel" ? `How it reads in #${chosenChannel.name}` : `How it reads for ${first.name || first.email}`} text={previewText} />
            )}
            {text.trim() && problem && <p className={`${common.error} ${styles.formError}`} role="alert">{problem}</p>}
            {error && <p className={`${common.error} ${styles.formError}`} role="alert">{error}</p>}
          </div>
          <div className={quidlo.dialogActions}>
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button onClick={() => setConfirming(true)} disabled={!ready || !enabled} title={enabled ? undefined : "Connect Slack first"}>
              <Send size={15} /> {mode === "channel" ? "Review post" : `Review message${recipients.size ? ` to ${audience}` : ""}`}
            </Button>
          </div>
        </>
      )}
    </Modal>
  );
}

/** One message: its text, and each person's status, read again every few seconds while it's sending. */
export function SlackMessageStatusDialog({ message, onClose }) {
  const query = useInternQuery("slack.message.status", { id: message.id });
  const view = query.data || message;
  usePolling(query, view.status === "sending");
  const state = slackMessageState(view);
  const recipients = view.recipients || NO_ROWS;
  return (
    <Modal
      open
      onOpenChange={(open) => { if (!open) onClose(); }}
      title={view.kind === "channel" ? `Post in ${view.channel || "a channel"}` : `Message to ${slackCount(recipients.length || ((view.counts?.sent || 0) + (view.counts?.failed || 0) + (view.counts?.pending || 0) + (view.counts?.skipped || 0)), "person", "people")}`}
      description={[view.createdByName ? `Sent by ${view.createdByName}` : "", slackDateTime(view.createdOn), view.doneOn ? `finished ${slackDateTime(view.doneOn)}` : ""].filter(Boolean).join(" · ") || "A message from the Slack app."}
      className={styles.composeModal}
    >
      <div className={styles.statusLine}>
        <span className={styles.linkStatus} data-tone={state.tone}>{state.label}</span>
        <small>{slackMessageCountsText(view)}</small>
        {view.status === "sending" && <small>Updates every few seconds.</small>}
      </div>
      <Preview label="Text" text={view.text || ""} />
      {view.error && <p className={styles.planNote}><span>{view.error}</span></p>}
      <QueryStatus query={query} label="this message" compact />
      {view.kind !== "channel" && recipients.length > 0 && (
        <ul className={styles.recipientList}>
          {recipients.map((recipient, index) => (
            <li key={`${recipient.applicationId}-${index}`}>
              <span className={styles.recipientName}>
                <strong>{recipient.name || "Intern"}</strong>
                {(recipient.reason || recipient.error) && <small data-warning={recipient.status === "failed" ? "true" : undefined}>{recipient.error || SLACK_RECIPIENT_REASONS[recipient.reason] || recipient.reason}</small>}
              </span>
              <span className={styles.recipientStatus} data-status={recipient.status}>{SLACK_RECIPIENT_STATUS_LABELS[recipient.status] || recipient.status}</span>
            </li>
          ))}
        </ul>
      )}
      <div className={`${quidlo.dialogActions} ${styles.accessDone}`}>
        <Button variant="secondary" onClick={onClose}>Close</Button>
      </div>
    </Modal>
  );
}
