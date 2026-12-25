"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Save, ShieldCheck, Sparkles, TriangleAlert } from "lucide-react";
import { useInternQuery } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Button, Panel } from "./DashboardUI";
import ui from "./pages.module.css";
import styles from "./settings.module.css";

const MODES = [
  { id: "off", label: "Off" },
  { id: "test", label: "Test accounts only" },
  { id: "on", label: "On for everyone selected below" },
];
const MODELS = [{ id: "claude-haiku-5-5", label: "Claude Haiku 5.5 (fast, low cost)" }, { id: "claude-opus-5-5", label: "Claude Opus 5.5 (strongest, about 40× the cost)" }];
const EFFORTS = [{ id: "low", label: "Low (fastest)" }, { id: "medium", label: "Medium" }, { id: "high", label: "High (slowest)" }];
const EFFECT = { allow: "Runs at once", approve: "Needs the person's approval", confirm: "Approval and typed confirmation", deny: "Never" };
const ms = value => typeof value === "number" ? `${(value / 1000).toFixed(1)} s` : "—";
/** Dollars, with more places for amounts under a cent (a question costs a fraction of one). */
const usd = value => `$${value > 0 && value < 0.01 ? value.toFixed(4) : value.toFixed(2)}`;

/** The Olentra Assistant in the candidate and intern portal: switch, limits and this month's use (admins only, audited). */
const SPEECH_MODEL_LABELS = { eleven_flash_v2_5: "Flash v2.5 (fastest, lowest cost)", eleven_multilingual_v2: "Multilingual v2 (richer)", eleven_v3: "v3 (most expressive, slower)" };
const FEEDBACK_REASONS = [["wrong", "Wrong information"], ["not_mine", "Not about their data"], ["not_done", "Didn't do what was asked"], ["too_long", "Too long or unclear"], ["other", "Something else"]];

/**
 * "Listen" for the chosen voice and model: a short sample from the server, made once per voice and
 * model and then kept, so trying voices again costs nothing.
 */
function VoicePreview({ commands, voiceId, model }) {
  const [state, setState] = useState({ busy: false, error: "", playing: false });
  const player = useRef(null);
  useEffect(() => () => { player.current?.pause(); }, []);
  // A different voice or model: stop the old sample.
  useEffect(() => { player.current?.pause(); setState({ busy: false, error: "", playing: false }); }, [voiceId, model]);
  const listen = async () => {
    if (state.playing) { player.current?.pause(); setState(old => ({ ...old, playing: false })); return; }
    setState({ busy: true, error: "", playing: false });
    const result = await commands.previewAssistantVoice({ voiceId, model });
    if (!result.ok) { setState({ busy: false, error: result.error || "The sample couldn't be made.", playing: false }); return; }
    const bytes = Uint8Array.from(atob(result.data.audio), char => char.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: result.data.mime || "audio/mpeg" }));
    player.current?.pause();
    const audio = new Audio(url);
    audio.onended = () => { URL.revokeObjectURL(url); setState(old => ({ ...old, playing: false })); };
    player.current = audio;
    try { await audio.play(); setState({ busy: false, error: "", playing: true }); }
    catch { setState({ busy: false, error: "Your browser blocked the sound. Press Listen again.", playing: false }); }
  };
  return (
    <div className={styles.voicePreview}>
      <button type="button" className={styles.voiceListen} onClick={listen} disabled={state.busy || !/^[A-Za-z0-9]{20}$/.test(voiceId || "")}>
        {state.busy ? "Making the sample…" : state.playing ? "Stop" : "Listen to this voice"}
      </button>
      <span>A short sample in the chosen voice and model. The first listen uses a few ElevenLabs credits; after that it's free.</span>
      {state.error && <p className={styles.error} role="alert"><TriangleAlert size={15} /> {state.error}</p>}
    </div>
  );
}

export default function AssistantSettings({ commands, notify }) {
  const query = useInternQuery("assistant.stats", {});
  const stats = query.data;
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (stats?.settings) setForm(stats.settings); }, [stats?.settings]);
  const set = (field, value) => { setForm(old => ({ ...old, [field]: value })); setError(""); };
  const changed = form && stats?.settings && JSON.stringify(form) !== JSON.stringify(stats.settings);

  async function save(event) {
    event.preventDefault();
    setBusy(true); setError("");
    const result = await commands.saveAssistantSettings(form);
    setBusy(false);
    if (!result.ok) { setError(result.error); return; }
    await query.refresh();
    notify(result.data.mode === "off" ? "The assistant is off." : result.data.mode === "test" ? "The assistant is on for test accounts only." : "The assistant is on.");
  }

  const spentShare = stats ? Math.min(100, Math.round((stats.spendUsd / Math.max(stats.budgetUsd, 0.01)) * 100)) : 0;
  return (
    <form onSubmit={save} className={styles.settingsForm}>
      <Panel className={styles.settingsPanel}>
        <div className={styles.sectionHeading}>
          <span><Sparkles size={19} /></span>
          <div>
            <h2>Portal assistant (candidates and interns)</h2>
            <p>An AI assistant in the candidate and intern portal. It answers from the person's own portal data and can prepare changes for them, but nothing changes until the person approves the card it shows (offers and withdrawals also need a typed word). Try it with test accounts before turning it on for everyone.</p>
          </div>
        </div>
        <QueryStatus query={query} label="assistant settings" compact />
        {stats && !stats.configured && <p className={styles.error} role="alert"><TriangleAlert size={15} /> No AI key is set on the server (ANTHROPIC_API_KEY), so the assistant can't run yet.</p>}
        {form && <>
          <div className={ui.formGrid}>
            <label className={ui.field}>Assistant
              <select value={form.mode} onChange={event => set("mode", event.target.value)}>
                {MODES.map(mode => <option key={mode.id} value={mode.id}>{mode.label}</option>)}
              </select>
            </label>
            <fieldset className={ui.field}>
              <legend>Who can use it</legend>
              <label><input type="checkbox" checked={form.stages.candidate} onChange={event => set("stages", { ...form.stages, candidate: event.target.checked })} /> Candidates (before joining)</label>
              <label><input type="checkbox" checked={form.stages.intern} onChange={event => set("stages", { ...form.stages, intern: event.target.checked })} /> Interns</label>
            </fieldset>
            <fieldset className={ui.field}>
              <legend>In the chat</legend>
              <label><input type="checkbox" checked={form.feedback !== false} onChange={event => set("feedback", event.target.checked)} /> Thumbs up/down on answers (a comment, with its question, is shown to staff below)</label>
              <label><input type="checkbox" checked={form.voiceInput === true} onChange={event => set("voiceInput", event.target.checked)} /> Voice input (dictation by the browser&apos;s speech service: in Chrome and Edge the audio goes to Google or Microsoft)</label>
            </fieldset>
            <fieldset className={ui.field}>
              <legend>Read-aloud voice</legend>
              <label><input type="radio" name="speechProvider" checked={form.speechProvider !== "elevenlabs"} onChange={() => set("speechProvider", "browser")} /> Each person&apos;s browser voices (free; sounds different on every device)</label>
              <label><input type="radio" name="speechProvider" checked={form.speechProvider === "elevenlabs"} onChange={() => set("speechProvider", "elevenlabs")} /> ElevenLabs voice (the same natural voice for everyone; the answer text goes to ElevenLabs, billed per character)</label>
              <label><input type="checkbox" checked={form.speechAutoPlay === true} onChange={event => set("speechAutoPlay", event.target.checked)} /> Speak each new answer aloud automatically (each person can turn this off with the speaker button in the chat; with ElevenLabs, every answer uses characters)</label>
              {form.speechProvider === "elevenlabs" && (
                <>
                  {stats?.speech && !stats.speech.configured && <p className={styles.error} role="alert"><TriangleAlert size={15} /> No ElevenLabs key is set on the server (ELEVENLABS_API_KEY), so people still hear their browser voices.</p>}
                  <label className={ui.field}>Voice
                    <select value={(stats?.speech?.voices || []).some(voice => voice.id === form.speechVoiceId) ? form.speechVoiceId : "custom"} onChange={event => { if (event.target.value !== "custom") set("speechVoiceId", event.target.value); }}>
                      {(stats?.speech?.voices || []).map(voice => <option key={voice.id} value={voice.id}>{voice.name}: {voice.note}</option>)}
                      <option value="custom">Another voice (enter its ID below)</option>
                    </select>
                  </label>
                  <label className={ui.field}>Voice ID (from the ElevenLabs voice library)
                    <input value={form.speechVoiceId || ""} maxLength={20} pattern="[A-Za-z0-9]{20}" onChange={event => set("speechVoiceId", event.target.value.trim())} />
                  </label>
                  <VoicePreview commands={commands} voiceId={form.speechVoiceId} model={form.speechModel} />
                  <label className={ui.field}>Voice model
                    <select value={form.speechModel} onChange={event => set("speechModel", event.target.value)}>
                      {(stats?.speech?.models || []).map(model => <option key={model} value={model}>{SPEECH_MODEL_LABELS[model] || model}</option>)}
                    </select>
                  </label>
                  <label className={ui.field}>Most characters read aloud a month (all people)
                    <input type="number" min={1000} max={10000000} step={1000} value={form.speechMonthlyChars} onChange={event => set("speechMonthlyChars", Number(event.target.value))} />
                  </label>
                </>
              )}
            </fieldset>
            <label className={ui.field}>Model
              <select value={form.model} onChange={event => set("model", event.target.value)}>
                {MODELS.map(model => <option key={model.id} value={model.id}>{model.label}</option>)}
              </select>
            </label>
            <label className={ui.field}>Effort
              <select value={form.effort} onChange={event => set("effort", event.target.value)}>
                {EFFORTS.map(effort => <option key={effort.id} value={effort.id}>{effort.label}</option>)}
              </select>
            </label>
            <label className={ui.field}>Monthly budget (US$)
              <input type="number" min={1} max={1000} step={1} value={form.monthlyBudgetUsd} onChange={event => set("monthlyBudgetUsd", Number(event.target.value))} />
            </label>
            <label className={ui.field}>Limit per person per month (US$)
              <input type="number" min={0.1} max={100} step={0.1} value={form.personMonthlyUsd} onChange={event => set("personMonthlyUsd", Number(event.target.value))} />
            </label>
            <label className={ui.field}>Questions per person per day
              <input type="number" min={1} max={500} step={1} value={form.dailyLimit} onChange={event => set("dailyLimit", Number(event.target.value))} />
            </label>
            <label className={ui.field}>Keep chats for (days)
              <input type="number" min={1} max={365} step={1} value={form.retentionDays} onChange={event => set("retentionDays", Number(event.target.value))} />
            </label>
            <label className={ui.field}>Data processing record
              <textarea rows={2} maxLength={500} value={form.processingNote} placeholder="e.g. Anthropic, data processing agreement signed 12 Dec 2026; processed in the US." onChange={event => set("processingNote", event.target.value)} />
            </label>
          </div>
          <p className={styles.helper}><ShieldCheck size={15} /> At the monthly budget the assistant pauses until the 1st; also set the same spend limit on the API key's workspace in the Claude Console. People can delete their own chats; erasing an applicant erases them too. Each change is recorded in Staff &amp; Roles → Activity.</p>
          {error && <p className={styles.error} role="alert">{error}</p>}
          <div className={styles.saveRow}>
            <span>{changed ? "Changes apply after saving." : <><Check size={15} /> Saved</>}</span>
            <Button type="submit" disabled={busy || !changed}><Save size={15} />{busy ? "Saving…" : "Save"}</Button>
          </div>
        </>}
      </Panel>

      {stats && <Panel className={styles.settingsPanel}>
        <div className={styles.sectionHeading}><div><h2>This month ({stats.month})</h2><p>Real accounts and test accounts together; test questions are also counted on their own.</p></div></div>
        <div className={ui.formGrid}>
          <div className={ui.field}>Spend<strong>{usd(stats.spendUsd)} of ${stats.budgetUsd} ({spentShare}%)</strong></div>
          <div className={ui.field}>Questions<strong>{stats.questions} ({stats.testQuestions} test) from {stats.people} {stats.people === 1 ? "person" : "people"}</strong></div>
          <div className={ui.field}>Time to first word<strong>median {ms(stats.firstWordMs.median)} · slowest 5% {ms(stats.firstWordMs.p95)}{stats.firstWordMs.from === "test" ? " (test accounts)" : ""}</strong></div>
          <div className={ui.field}>Problems<strong>{stats.failed} failed · {stats.cancelled} stopped · {stats.deniedLookups} refused lookups</strong></div>
          <div className={ui.field}>Changes<strong>{stats.actions ? `${stats.actions.executed} done · ${stats.actions.failed} refused by the portal · ${stats.actions.rejected} declined · ${stats.actions.expired} expired · ${stats.actions.edited} edited before approval` : "—"}</strong></div>
                    <div className={ui.field}>Processed in<strong>{stats.regions.length ? stats.regions.join(", ") : "—"}</strong></div>
          <div className={ui.field}>Read aloud<strong>{stats.speech?.provider === "elevenlabs" ? `${stats.speech.chars.toLocaleString("en-IN")} of ${stats.speech.limit.toLocaleString("en-IN")} characters (${stats.speech.requests} answers)${stats.speech.configured ? "" : " · key not set"}` : "Browser voices"}</strong></div>
          <div className={ui.field}>Answer feedback<strong>{stats.feedback ? `${stats.feedback.up} 👍 · ${stats.feedback.down} 👎${stats.feedback.down ? ` (${FEEDBACK_REASONS.filter(([key]) => stats.feedback.reasons?.[key]).map(([key, label]) => `${label.toLowerCase()} ${stats.feedback.reasons[key]}`).join(", ") || "no reason given"})` : ""}` : "—"}</strong></div>
          <div className={ui.field}>Version<strong>{stats.agent.id} {stats.agent.version} · policy {stats.policyVersion} · prompt {stats.promptHash}</strong></div>
        </div>
        {stats.feedback?.recent?.length > 0 && (
          <div className={styles.feedbackList}>
            <h3>Recent thumbs-down with a comment</h3>
            <p>Only what the person chose to send: their reason, comment and the question it was about.</p>
            <ul>
              {stats.feedback.recent.map((item, index) => (
                <li key={`${item.at}-${index}`}>
                  <span>{new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(item.at))} IST · {FEEDBACK_REASONS.find(([key]) => key === item.reason)?.[1] || "No reason"}{item.test ? " · test account" : ""}</span>
                  {item.question && <q>{item.question}</q>}
                  <p>{item.comment}</p>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Panel>}

      {stats && <Panel className={styles.settingsPanel}>
        <div className={styles.sectionHeading}><div><h2>What the assistant may do</h2><p>Its policy. Anything not listed is refused, even if the person could do it in the portal themselves. Changes always wait for the person's approval.</p></div></div>
        <div className={ui.tableWrap}>
          <table className={ui.table}>
            <thead><tr><th>Lookup or change</th><th>For</th><th>Rule</th><th>Why</th></tr></thead>
            <tbody>{stats.policy.map(rule => <tr key={rule.id}><td>{rule.tool.replaceAll("_", " ")}</td><td>{rule.stages.map(stage => stage === "intern" ? "Interns" : "Candidates").join(", ")}</td><td>{EFFECT[rule.effect]}</td><td>{rule.why}</td></tr>)}</tbody>
          </table>
        </div>
      </Panel>}
    </form>
  );
}
