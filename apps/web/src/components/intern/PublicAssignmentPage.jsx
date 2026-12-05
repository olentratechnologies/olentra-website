"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { AlertTriangle, CheckCircle2, Clock3, FileText, Github, Globe, Link2, Lock, PlayCircle, Rocket, Send } from "lucide-react";
import { openPublicAssignment, startPublicAssignment, submitPublicAssignment } from "@/lib/intern-client.mjs";
import { ASSIGNMENT_TOKEN_RE, countdownText, formatWhen, handInProblem, hoursLabel, linkErrorMessage } from "@/lib/intern/public-assignment.mjs";
import styles from "./public-assignment.module.css";

/** Links in the brief open safely in a new tab; images aren't shown. */
const markdownComponents = {
  a: ({ href, children }) => <a href={href} rel="noopener noreferrer nofollow" target={/^https?:/.test(href || "") ? "_blank" : undefined}>{children}</a>,
  img: () => null,
};
/** How each kind of hand-in field looks. */
const FIELD = {
  video: { icon: PlayCircle, placeholder: "https://www.loom.com/share/… or an unlisted YouTube / Google Drive link" },
  website: { icon: Globe, placeholder: "https://your-site.vercel.app" },
  github: { icon: Github, placeholder: "https://github.com/your-name/your-repo" },
  link: { icon: Link2, placeholder: "https://…" },
  text: { icon: FileText, placeholder: "" },
};

function useNow(enabled) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [enabled]);
  return now;
}

/** The time left (or how long past the deadline), counting down every second. */
function Countdown({ dueAt, label, late }) {
  const now = useNow(true);
  const ms = Date.parse(dueAt) - now;
  if (!Number.isFinite(ms)) return null;
  const state = ms < 0 ? "late" : ms < 4 * 3600_000 ? "soon" : "ok";
  return (
    <div className={styles.countdown} data-state={state} role="timer" aria-live="off">
      <Clock3 size={20} aria-hidden="true" />
      <div>
        <strong>{countdownText(ms)}</strong>
        <small>{ms >= 0 ? `${label} · due ${formatWhen(dueAt)}` : late ? `past the deadline (${formatWhen(dueAt)}). You can still hand in; it will be marked late.` : `past the deadline (${formatWhen(dueAt)})`}</small>
      </div>
    </div>
  );
}

function StatusCard({ icon: Icon = AlertTriangle, tone = "info", title, children }) {
  return (
    <div className={styles.status} data-tone={tone} role="status">
      <Icon size={22} aria-hidden="true" />
      <div><h2>{title}</h2>{children}</div>
    </div>
  );
}

const newKey = () => (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, "");

/**
 * An applicant's assignment, opened from the personal link in their email: the brief, a live
 * countdown, a self-check list and the hand-in form. Works without an account; the link's token
 * only ever travels in request bodies.
 */
export default function PublicAssignmentPage({ token = "", preview = "" }) {
  const [state, setState] = useState({ status: "loading", data: null, error: null });
  const [values, setValues] = useState(null);
  const [checked, setChecked] = useState(() => new Set());
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [confirmStart, setConfirmStart] = useState(false);
  // One key per hand-in attempt: a retry of the same values reuses it, so it never hands in twice.
  const attempt = useRef({ key: "", values: "" });
  const data = state.data;

  const load = useCallback(async () => {
    if (!preview && !ASSIGNMENT_TOKEN_RE.test(token)) {
      setState({ status: "error", data: null, error: { code: "NOT_FOUND" } });
      return;
    }
    try {
      const result = await openPublicAssignment(preview ? { preview } : { token });
      setState({ status: "ready", data: result, error: null });
    } catch (error) {
      setState({ status: "error", data: null, error });
    }
  }, [token, preview]);
  useEffect(() => { void load(); }, [load]);

  if (state.status === "loading") {
    return <main className={styles.page} id="main-content" data-theme="light"><div className={styles.container}><p className={styles.loading} role="status">Opening your assignment…</p></div></main>;
  }
  if (state.status === "error") {
    const message = linkErrorMessage(state.error);
    return (
      <main className={styles.page} id="main-content" data-theme="light">
        <div className={styles.container}>
          <StatusCard tone="error" title={message.title}><p>{message.body}</p><p>Questions? Write to <a href="mailto:intern.support@olentratechnologies.com">intern.support@olentratechnologies.com</a>.</p></StatusCard>
        </div>
      </main>
    );
  }

  const phase = data.phase;
  const deliverables = data.deliverables || [];
  const submission = data.submission;
  const form = values || Object.fromEntries([...deliverables.map((item) => [item.id, submission?.values?.[item.id] || ""]), ["notes", submission?.notes || ""]]);
  const set = (field) => (event) => { setSaved(false); setProblem(""); setValues({ ...form, [field]: event.target.value }); };
  const required = deliverables.filter((item) => item.required);

  async function start() {
    setBusy(true); setProblem("");
    try {
      const result = await startPublicAssignment(token);
      setState({ status: "ready", data: result, error: null });
      setConfirmStart(false);
    } catch (error) {
      setProblem(error.message || "We couldn’t start the assignment. Please try again.");
    } finally { setBusy(false); }
  }

  async function submit(event) {
    event.preventDefault();
    const issue = handInProblem(form, deliverables);
    if (issue) { setProblem(issue); return; }
    const fingerprint = JSON.stringify(form);
    if (attempt.current.values !== fingerprint) attempt.current = { key: newKey(), values: fingerprint };
    setBusy(true); setProblem(""); setSaved(false);
    try {
      const result = await submitPublicAssignment(token, form, attempt.current.key);
      setState({ status: "ready", data: { ...data, ...result }, error: null });
      setValues(null);
      setSaved(true);
      attempt.current = { key: "", values: "" };
    } catch (error) {
      if (error.code === "CLOSED" || error.code === "CONFLICT") await load();
      setProblem(error.message || "We couldn’t save your hand-in. Please try again.");
    } finally { setBusy(false); }
  }

  const header = (
    <header className={styles.hero}>
      <span className={styles.eyebrow}>{data.program ? `${data.program} · Assignment` : "Assignment"}</span>
      <h1>{data.title}</h1>
      {phase !== "preview" && data.firstName && <p className={styles.greeting}>Hi {data.firstName}, thanks for applying to Olentra Technologies.</p>}
    </header>
  );

  if (phase === "closed") {
    return (
      <main className={styles.page} id="main-content" data-theme="light">
        <div className={styles.container}>
          {header}
          <StatusCard icon={Lock} title="This assignment is closed"><p>Your application is no longer active, so this assignment can’t be handed in. Thank you for your interest in Olentra.</p></StatusCard>
        </div>
      </main>
    );
  }
  if (phase === "start-expired") {
    return (
      <main className={styles.page} id="main-content" data-theme="light">
        <div className={styles.container}>
          {header}
          <StatusCard icon={Clock3} tone="error" title="The time to start has passed"><p>This assignment needed to be started by {formatWhen(data.startBy)}. If you need more time, write to <a href="mailto:intern.support@olentratechnologies.com">intern.support@olentratechnologies.com</a>.</p></StatusCard>
        </div>
      </main>
    );
  }
  if (phase === "not-started") {
    return (
      <main className={styles.page} id="main-content" data-theme="light">
        <div className={styles.container}>
          {header}
          <section className={styles.startCard} aria-labelledby="start-heading">
            <Rocket size={28} aria-hidden="true" />
            <h2 id="start-heading">Start when you’re ready</h2>
            <p>Once you press Start, you have <strong>{hoursLabel(data.timer?.hours)}</strong> to hand in. The full brief opens when you start.</p>
            <p>Start before <strong>{formatWhen(data.startBy)}</strong>.</p>
            {required.length > 0 && <p>You’ll hand in: {required.map((item) => item.label).join(", ")}.</p>}
            {problem && <p className={styles.error} role="alert">{problem}</p>}
            {confirmStart ? (
              <div className={styles.actions}>
                <button type="button" className={styles.primary} disabled={busy} onClick={() => void start()}>{busy ? "Starting…" : `Yes, start my ${hoursLabel(data.timer?.hours)}`}</button>
                <button type="button" className={styles.secondary} disabled={busy} onClick={() => setConfirmStart(false)}>Not yet</button>
              </div>
            ) : (
              <button type="button" className={styles.primary} onClick={() => setConfirmStart(true)}><PlayCircle size={17} aria-hidden="true" /> Start the assignment</button>
            )}
          </section>
        </div>
      </main>
    );
  }

  const editable = Boolean(data.canHandIn);
  const showCountdown = data.dueAt && (phase === "open" || phase === "late" || phase === "preview") && !(submission && phase === "late" && !editable);

  return (
    <main className={styles.page} id="main-content" data-theme="light">
      {phase === "preview" && <p className={styles.previewBanner} role="status">Preview: this is how applicants see the assignment (with a sample deadline). Handing in is turned off. The link expires 15 minutes after it was opened from the dashboard.</p>}
      <div className={styles.container}>
        {header}
        {showCountdown && <Countdown dueAt={data.dueAt} label={submission ? "left to update your hand-in" : "left"} late={phase === "late"} />}
        {phase === "reviewed" && <StatusCard icon={CheckCircle2} tone="success" title="Reviewed by the Olentra team"><p>Thank you! Your assignment has been reviewed. The next steps will come from the Olentra team by email.</p></StatusCard>}
        {phase === "ended" && !submission && <StatusCard icon={Clock3} tone="error" title="The deadline has passed"><p>This assignment was due {formatWhen(data.dueAt)}. If something got in the way, write to <a href="mailto:intern.support@olentratechnologies.com">intern.support@olentratechnologies.com</a>.</p></StatusCard>}
        {submission && phase !== "reviewed" && (
          <StatusCard icon={CheckCircle2} tone="success" title={`Handed in${submission.late ? " after the deadline" : ""}`}>
            <p>We received your work on {formatWhen(submission.submittedAt)}{submission.version > 1 ? ` (update ${submission.version - 1})` : ""}. {editable ? "You can update it below until the deadline." : "Our team will review it, and the next steps will come from us."}</p>
          </StatusCard>
        )}
        <div className={styles.layout}>
          <article className={styles.brief} aria-label="Assignment brief">
            <Markdown remarkPlugins={[remarkGfm]} components={markdownComponents} skipHtml>{data.brief}</Markdown>
          </article>
          <aside className={styles.side}>
            {data.checklist?.length > 0 && (
              <section className={styles.panel} aria-labelledby="checklist-heading">
                <h2 id="checklist-heading">Before you hand in</h2>
                <p className={styles.hint}>A quick self-check, just for you.</p>
                <ul className={styles.checklist}>
                  {data.checklist.map((item) => (
                    <li key={item}>
                      <label>
                        <input type="checkbox" checked={checked.has(item)} onChange={() => setChecked((current) => { const next = new Set(current); if (next.has(item)) next.delete(item); else next.add(item); return next; })} />
                        <span>{item}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <section className={styles.panel} aria-labelledby="hand-in-heading">
              <h2 id="hand-in-heading">{submission ? "Your hand-in" : "Hand in your work"}</h2>
              <form className={styles.form} onSubmit={submit} noValidate>
                <fieldset disabled={!editable || busy}>
                  {deliverables.map((item) => {
                    const field = FIELD[item.type] || FIELD.link, Icon = field.icon;
                    return (
                      <label key={item.id} className={styles.field}>
                        <span className={styles.label}><Icon size={15} aria-hidden="true" /> {item.label}{item.required ? "" : " (optional)"}</span>
                        {item.type === "text"
                          ? <textarea rows={4} maxLength={3000} value={form[item.id] || ""} onChange={set(item.id)} />
                          : <input type="url" inputMode="url" autoComplete="url" placeholder={field.placeholder} value={form[item.id] || ""} onChange={set(item.id)} />}
                        {item.hint && <small className={styles.hint}>{item.hint}</small>}
                      </label>
                    );
                  })}
                  <label className={styles.field}>
                    <span className={styles.label}>Notes (optional)</span>
                    <textarea rows={3} maxLength={3000} placeholder="Anything we should know: what’s unfinished, what you’d improve next…" value={form.notes || ""} onChange={set("notes")} />
                  </label>
                </fieldset>
                {problem && <p className={styles.error} role="alert">{problem}</p>}
                {saved && <p className={styles.saved} role="status"><CheckCircle2 size={15} aria-hidden="true" /> Saved. We’ve emailed you a confirmation.</p>}
                {editable && (
                  <button type="submit" className={styles.primary} disabled={busy}>
                    <Send size={16} aria-hidden="true" /> {busy ? "Saving…" : submission ? "Update my hand-in" : "Hand in my assignment"}
                  </button>
                )}
                {phase === "preview" && <p className={styles.hint}>Handing in is turned off in the preview.</p>}
              </form>
            </section>
            <p className={styles.help}>Questions about the assignment? Write to <a href="mailto:intern.support@olentratechnologies.com">intern.support@olentratechnologies.com</a>. <Link href="/careers/intern">Olentra internships</Link></p>
          </aside>
        </div>
      </div>
    </main>
  );
}
