"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { AlertTriangle, ArrowRight, CalendarDays, Check, CheckCircle2, Clock3, FileText, Github, Globe, Link2, Lock, PlayCircle, Send, ShieldCheck, Sparkles, Timer, UserRoundCheck } from "lucide-react";
import { openPublicAssignment, startPublicAssignment, submitPublicAssignment } from "@/lib/intern-client.mjs";
import { ASSIGNMENT_TOKEN_RE, formatWhen, handInProblem, hoursLabel, linkErrorMessage } from "@/lib/intern/public-assignment.mjs";
import ReferenceArt from "./ReferenceArt";
import careers from "./intern.module.css";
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
const SUPPORT = "intern.support@olentratechnologies.com";

function useNow(enabled) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [enabled]);
  return now;
}

/** "Day-1 Assignment: Build a Professional 3D Website" → a label, the lead words and an accented ending, like the careers hero. */
function splitTitle(title = "") {
  const colon = title.indexOf(":");
  const label = colon > 0 ? title.slice(0, colon).trim() : "";
  const rest = (colon > 0 ? title.slice(colon + 1) : title).trim();
  const words = rest.split(/\s+/);
  if (words.length < 3) return { label, lead: rest, accent: "" };
  return { label, lead: words.slice(0, -2).join(" "), accent: words.slice(-2).join(" ") };
}

const scrollTo = (id) => (event) => {
  const target = document.getElementById(id);
  if (!target) return;
  event.preventDefault();
  target.scrollIntoView({ behavior: "smooth", block: "start" });
};

/** The glass deadline card beside the hero: days, hours, minutes and seconds, like the careers countdown. */
function DeadlineCard({ data, phase }) {
  const counting = Boolean(data.dueAt) && (phase === "open" || phase === "late" || phase === "preview");
  const now = useNow(counting);
  const due = Date.parse(data.dueAt || "");
  const ms = Number.isFinite(due) ? due - now : NaN;
  const submitted = Boolean(data.submission);
  const late = counting && ms < 0;
  const soon = counting && ms >= 0 && ms < 4 * 3600_000;
  const state = phase === "reviewed" || (submitted && !data.canHandIn) ? "done" : late || phase === "ended" || phase === "start-expired" || phase === "closed" ? "late" : soon ? "soon" : "open";
  const status = phase === "reviewed" ? "Reviewed by the team"
    : phase === "closed" ? "Closed"
    : phase === "not-started" ? "Starts when you press Start"
    : phase === "start-expired" ? "Start time passed"
    : phase === "ended" ? "Deadline passed"
    : late ? (submitted ? "Handed in late" : "Late hand-ins still accepted")
    : submitted ? "Handed in · you can still update"
    : soon ? "Due soon" : "Open for hand-in";
  const total = Math.max(0, Number.isFinite(ms) ? ms : 0);
  const units = [["Days", Math.floor(total / 86_400_000)], ["Hrs", Math.floor((total % 86_400_000) / 3600_000)], ["Min", Math.floor((total % 3600_000) / 60_000)], ["Sec", Math.floor((total % 60_000) / 1000)]];
  const dateLine = data.dueAt ? formatWhen(data.dueAt) : data.startBy ? formatWhen(data.startBy) : "";
  return (
    <div className={styles.deadlineCard} data-state={state}>
      <div className={styles.cardHeader}>
        <span className={styles.emblem} aria-hidden="true"><Timer size={18} strokeWidth={1.8} /></span>
        <div>
          <span className={styles.cardTitle}>{phase === "not-started" ? "Time limit" : "Assignment deadline"}</span>
          <span className={styles.cardStatus}><span className={styles.dot} aria-hidden="true" />{status}</span>
        </div>
      </div>
      {phase === "not-started" ? (
        <div className={styles.bigValue}><strong>{hoursLabel(data.timer?.hours)}</strong><small>once you press Start</small></div>
      ) : counting && ms >= 0 ? (
        <div className={styles.cardBody} role="timer" aria-live="off" aria-label={`${units[0][1]} days, ${units[1][1]} hours and ${units[2][1]} minutes left`}>
          <span className={styles.caption}>Time left to hand in</span>
          <span className={styles.units}>
            {units.map(([label, value]) => (
              <span key={label} className={styles.unit}><span className={styles.digits}>{String(value).padStart(2, "0")}</span><span className={styles.unitLabel}>{label}</span></span>
            ))}
          </span>
        </div>
      ) : (
        <div className={styles.bigValue}><strong>{state === "done" ? "Handed in" : phase === "closed" ? "Closed" : "Deadline passed"}</strong><small>{late && data.canHandIn ? "You can still hand in; it will be marked late." : state === "done" ? "Thank you. The team will be in touch." : " "}</small></div>
      )}
      {dateLine && (
        <div className={styles.cardFooter}>
          <CalendarDays size={15} strokeWidth={1.8} aria-hidden="true" />
          <span>{phase === "not-started" || (!data.dueAt && data.startBy) ? `Start by ${dateLine}` : `Due ${dateLine}`}</span>
        </div>
      )}
    </div>
  );
}

function StatusCard({ icon: Icon = AlertTriangle, tone = "info", title, children }) {
  return (
    <div className={styles.status} data-tone={tone} role="status">
      <span className={styles.statusIcon}><Icon size={20} aria-hidden="true" /></span>
      <div><h2>{title}</h2>{children}</div>
    </div>
  );
}

const newKey = () => (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, "");

/** A centred message on the careers background, for links that don't open an assignment. */
function Shell({ children }) {
  return (
    <main className={`${careers.page} ${styles.page}`} id="main-content" data-theme="light">
      <div className={`${careers.container} ${styles.shell}`}>{children}</div>
    </main>
  );
}

/**
 * An applicant's assignment, opened from the personal link in their email, in the careers page's
 * look: the hero with a live deadline card, how it works, the brief, a self-check list and the
 * hand-in form. Works without an account; the link's token only ever travels in request bodies.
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
    return <Shell><p className={styles.loading} role="status"><span className={styles.spinner} aria-hidden="true" /> Opening your assignment…</p></Shell>;
  }
  if (state.status === "error") {
    const message = linkErrorMessage(state.error);
    return (
      <Shell>
        <StatusCard tone="error" title={message.title}><p>{message.body}</p><p>Questions? Write to <a href={`mailto:${SUPPORT}`}>{SUPPORT}</a>.</p></StatusCard>
      </Shell>
    );
  }

  const phase = data.phase;
  const deliverables = data.deliverables || [];
  const submission = data.submission;
  const required = deliverables.filter((item) => item.required);
  const form = values || Object.fromEntries([...deliverables.map((item) => [item.id, submission?.values?.[item.id] || ""]), ["notes", submission?.notes || ""]]);
  const set = (field) => (event) => { setSaved(false); setProblem(""); setValues({ ...form, [field]: event.target.value }); };
  const title = splitTitle(data.title);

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

  const editable = Boolean(data.canHandIn);
  const started = !["not-started", "start-expired", "closed"].includes(phase);
  const facts = [
    { icon: Clock3, text: `${hoursLabel(data.timer?.hours)} ${data.timer?.mode === "start" ? "from Start" : "to hand in"}` },
    required.length ? { icon: Github, text: required.map((item) => item.label).join(" + ") } : null,
    { icon: UserRoundCheck, text: "No account needed" },
    data.acceptLate ? { icon: ShieldCheck, text: "Late hand-ins accepted" } : null,
  ].filter(Boolean);

  return (
    <main className={`${careers.page} ${styles.page}`} id="main-content" data-theme="light">
      {phase === "preview" && <p className={careers.previewBanner} role="status">Preview: this is how applicants see the assignment (with a sample deadline). Handing in is turned off. The link expires 15 minutes after it was opened from the dashboard.</p>}
      <section className={styles.hero} aria-labelledby="assignment-title">
        <div className={`${careers.container} ${styles.heroInner}`}>
          <div className={styles.heroCopy}>
            <div className={careers.eyebrow}>
              <ReferenceArt name="rocket" className={styles.eyebrowArt} />
              <span>{[data.program, title.label || "Assignment"].filter(Boolean).join(" · ")}</span>
            </div>
            <h1 id="assignment-title">{title.lead}{title.accent && <> <span>{title.accent}</span></>}</h1>
            {phase !== "preview" && data.firstName && <p className={styles.tagline}>Hi {data.firstName}, your next step.</p>}
            <p className={styles.description}>
              Thanks for applying to <strong>Olentra Technologies</strong>. {phase === "closed" ? "This assignment is no longer open." : phase === "not-started" ? "Read how it works, then start the clock when you’re ready." : "Read the brief, build it, and hand in your links on this page before the deadline."}
            </p>
            {started && phase !== "reviewed" && (
              <div className={styles.heroActions}>
                {(editable || phase === "preview") && <a className={careers.primaryButton} href="#hand-in" onClick={scrollTo("hand-in")}>{submission ? "Update my hand-in" : "Hand in my work"} <ArrowRight size={15} aria-hidden="true" /></a>}
                <a className={careers.secondaryButton} href="#brief" onClick={scrollTo("brief")}><ReferenceArt name="book" className={styles.buttonArt} /> Read the brief</a>
              </div>
            )}
            {phase !== "closed" && (
              <ul className={styles.facts} aria-label="Assignment details">
                {facts.map(({ icon: Icon, text }) => <li key={text}><Icon size={15} aria-hidden="true" /><span>{text}</span></li>)}
              </ul>
            )}
          </div>
          <div className={styles.heroVisual}>
            <ReferenceArt name="hero" className={styles.heroArt} />
            {phase !== "closed" && <DeadlineCard data={data} phase={phase} />}
          </div>
        </div>
      </section>

      <div className={`${careers.container} ${styles.content}`}>
        {phase === "closed" && <StatusCard icon={Lock} title="This assignment is closed"><p>Your application is no longer active, so this assignment can’t be handed in. Thank you for your interest in Olentra.</p></StatusCard>}
        {phase === "start-expired" && <StatusCard icon={Clock3} tone="error" title="The time to start has passed"><p>This assignment needed to be started by {formatWhen(data.startBy)}. If you need more time, write to <a href={`mailto:${SUPPORT}`}>{SUPPORT}</a>.</p></StatusCard>}
        {phase === "reviewed" && <StatusCard icon={CheckCircle2} tone="success" title="Reviewed by the Olentra team"><p>Thank you! Your assignment has been reviewed. The next steps will come from the Olentra team by email.</p></StatusCard>}
        {phase === "ended" && !submission && <StatusCard icon={Clock3} tone="error" title="The deadline has passed"><p>This assignment was due {formatWhen(data.dueAt)}. If something got in the way, write to <a href={`mailto:${SUPPORT}`}>{SUPPORT}</a>.</p></StatusCard>}
        {submission && phase !== "reviewed" && (
          <StatusCard icon={CheckCircle2} tone="success" title={`Handed in${submission.late ? " after the deadline" : ""}`}>
            <p>We received your work on {formatWhen(submission.submittedAt)}{submission.version > 1 ? ` (update ${submission.version - 1})` : ""}. {editable ? "You can update it below until the deadline." : "Our team will review it, and the next steps will come from us."}</p>
          </StatusCard>
        )}

        {phase !== "closed" && phase !== "start-expired" && (
          <section className={styles.steps} aria-label="How it works">
            {[
              { art: "book", title: "Read the brief", text: started ? "Everything you need is below: what to build, the stack and how we evaluate." : "The full brief opens when you start." },
              { art: "chip", title: "Build & deploy", text: `You have ${hoursLabel(data.timer?.hours)}${data.timer?.mode === "start" ? " from when you press Start" : ""}. Any AI tools are welcome.` },
              { art: "plane", title: "Hand in your links", text: required.length ? `${required.map((item) => item.label).join(" and ")}${deliverables.length > required.length ? ", plus anything optional" : ""}.` : "Your links, on this page." },
            ].map((step, index) => (
              <article key={step.title} className={styles.step}>
                <span className={styles.stepArt}><ReferenceArt name={step.art} className={styles.stepIcon} /></span>
                <div><span className={styles.stepNumber}>Step {index + 1}</span><h3>{step.title}</h3><p>{step.text}</p></div>
              </article>
            ))}
          </section>
        )}

        {phase === "not-started" && (
          <section className={styles.startCard} aria-labelledby="start-heading">
            <span className={careers.sectionEyebrow}>Ready when you are</span>
            <h2 id="start-heading">Start your {hoursLabel(data.timer?.hours)}</h2>
            <p>Once you press Start, the brief opens and the clock starts. Start before <strong>{formatWhen(data.startBy)}</strong>.</p>
            {problem && <p className={styles.error} role="alert">{problem}</p>}
            {confirmStart ? (
              <div className={styles.heroActions}>
                <button type="button" className={careers.primaryButton} disabled={busy} onClick={() => void start()}>{busy ? "Starting…" : `Yes, start my ${hoursLabel(data.timer?.hours)}`}</button>
                <button type="button" className={careers.secondaryButton} disabled={busy} onClick={() => setConfirmStart(false)}>Not yet</button>
              </div>
            ) : (
              <button type="button" className={careers.primaryButton} onClick={() => setConfirmStart(true)}><PlayCircle size={16} aria-hidden="true" /> Start the assignment</button>
            )}
          </section>
        )}

        {started && (
          <section id="brief" className={styles.workspace} aria-labelledby="brief-heading">
            <div className={styles.sectionHeading}>
              <span className={careers.sectionEyebrow}>The brief</span>
              <h2 id="brief-heading">What you’ll build</h2>
              <p>Take your time to read it all. When you’re done, hand in your links with the form{deliverables.length ? " beside it" : ""}.</p>
            </div>
            <div className={styles.layout}>
              <article className={styles.brief} aria-label="Assignment brief">
                <Markdown remarkPlugins={[remarkGfm]} components={markdownComponents} skipHtml>{data.brief}</Markdown>
              </article>
              <aside className={styles.side}>
                {data.checklist?.length > 0 && (
                  <section className={styles.panel} aria-labelledby="checklist-heading">
                    <div className={styles.panelHead}><Sparkles size={17} aria-hidden="true" /><h2 id="checklist-heading">Before you hand in</h2></div>
                    <p className={styles.hint}>A quick self-check, just for you · {checked.size}/{data.checklist.length} done</p>
                    <ul className={styles.checklist}>
                      {data.checklist.map((item) => (
                        <li key={item}>
                          <label data-on={checked.has(item)}>
                            <input type="checkbox" checked={checked.has(item)} onChange={() => setChecked((current) => { const next = new Set(current); if (next.has(item)) next.delete(item); else next.add(item); return next; })} />
                            <span className={styles.tick} aria-hidden="true"><Check size={12} strokeWidth={3} /></span>
                            <span>{item}</span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
                <section id="hand-in" className={`${styles.panel} ${styles.handIn}`} aria-labelledby="hand-in-heading">
                  <div className={styles.panelHead}><Send size={17} aria-hidden="true" /><h2 id="hand-in-heading">{submission ? "Your hand-in" : "Hand in your work"}</h2></div>
                  <form className={styles.form} onSubmit={submit} noValidate>
                    <fieldset disabled={!editable || busy}>
                      {deliverables.map((item) => {
                        const field = FIELD[item.type] || FIELD.link, Icon = field.icon;
                        return (
                          <label key={item.id} className={styles.field}>
                            <span className={styles.label}>{item.label}{item.required ? <em className={styles.required}>Required</em> : <em className={styles.optional}>Optional</em>}</span>
                            {item.type === "text"
                              ? <textarea rows={4} maxLength={3000} value={form[item.id] || ""} onChange={set(item.id)} />
                              : <span className={styles.inputWrap}><Icon size={16} aria-hidden="true" /><input type="url" inputMode="url" autoComplete="url" placeholder={field.placeholder} value={form[item.id] || ""} onChange={set(item.id)} /></span>}
                            {item.hint && <small className={styles.hint}>{item.hint}</small>}
                          </label>
                        );
                      })}
                      <label className={styles.field}>
                        <span className={styles.label}>Notes <em className={styles.optional}>Optional</em></span>
                        <textarea rows={3} maxLength={3000} placeholder="Anything we should know: what’s unfinished, what you’d improve next…" value={form.notes || ""} onChange={set("notes")} />
                      </label>
                    </fieldset>
                    {problem && <p className={styles.error} role="alert">{problem}</p>}
                    {saved && <p className={styles.saved} role="status"><CheckCircle2 size={15} aria-hidden="true" /> Saved. We’ve emailed you a confirmation.</p>}
                    {editable && (
                      <button type="submit" className={`${careers.primaryButton} ${styles.submit}`} disabled={busy}>
                        {busy ? "Saving…" : submission ? "Update my hand-in" : "Hand in my assignment"} <ArrowRight size={15} aria-hidden="true" />
                      </button>
                    )}
                    {phase === "preview" && <p className={styles.hint}>Handing in is turned off in the preview.</p>}
                  </form>
                </section>
                <p className={styles.help}>Questions about the assignment? Write to <a href={`mailto:${SUPPORT}`}>{SUPPORT}</a>. <Link href="/careers/intern">Olentra internships</Link></p>
              </aside>
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
