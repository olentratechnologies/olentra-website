"use client";

import { useEffect, useState } from "react";
import Markdown from "react-markdown";
import { CheckCircle2, ClipboardList, Clock3, Github, Globe, PlayCircle, Send } from "lucide-react";
import { useInternship } from "@/components/intern/InternshipProvider";
import { useInternQuery } from "@/components/intern/useInternQuery";
import { Button, EmptyState, ErrorMessage, Heading, Loading, Notice, Panel, useAction } from "./PortalUI";
import styles from "./portal.module.css";
import own from "./assignment.module.css";
import { HandbookLockNotice, useHandbookStatus } from "./HandbookStatus";

const when = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) + " IST" : "");

function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), intervalMs); return () => clearInterval(timer); }, [intervalMs]);
  return now;
}

/** "13:04:52 left" counting down; "2h 10m past the deadline" after. */
function Countdown({ dueAt, handedIn = false }) {
  const now = useNow();
  const ms = Date.parse(dueAt) - now;
  if (!Number.isFinite(ms)) return null;
  const abs = Math.abs(ms);
  const h = Math.floor(abs / 3600_000), m = Math.floor((abs % 3600_000) / 60_000), s = Math.floor((abs % 60_000) / 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return (
    <div className={own.countdown} data-state={ms < 0 ? "late" : ms < 4 * 3600_000 ? "soon" : "ok"} role="timer" aria-live="off">
      <Clock3 size={18} />
      <div>
        <strong>{ms >= 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${h}h ${m}m`}</strong>
        <small>{ms >= 0 ? `${handedIn ? "left to update your hand-in" : "left"} · due ${when(dueAt)}` : `past the deadline (${when(dueAt)}). You can still hand in; it will be marked late.`}</small>
      </div>
    </div>
  );
}

const CHECKLIST = [
  "Next.js frontend with a 3D scene",
  "Bun + Elysia backend",
  "Contact form sends a real email over SMTP (app password)",
  "No passwords or secrets in the repository",
  "Deployed and working, including the contact form",
  "Public GitHub repo with a README",
  "Video walkthrough (5–10 min) with view access",
];

/** The intern's Day-1 assignment: brief, countdown and the three-link hand-in. */
export default function PortalAssignment() {
  const { ready, commands } = useInternship();
  const handbook = useHandbookStatus();
  // Until a locking handbook is acknowledged, only the deadline shows (and opening isn't recorded).
  const gated = handbook.locked;
  const query = useInternQuery("assessment.mine", gated ? { peek: true } : {}, { enabled: handbook.settled });
  const action = useAction();
  const assessment = query.data?.assessment;
  const [form, setForm] = useState(null);
  const [checked, setChecked] = useState(() => new Set());
  const [saved, setSaved] = useState(false);
  const submission = assessment?.submission;
  const values = form || { videoUrl: submission?.videoUrl || "", liveUrl: submission?.liveUrl || "", repoUrl: submission?.repoUrl || "", notes: submission?.notes || "" };

  if (!ready || !handbook.settled || (query.loading && !query.data)) return <Loading />;
  if (query.error && !query.data) return <Panel><ErrorMessage>{typeof query.error === "string" ? query.error : "We couldn’t load your assignment. Refresh to try again."}</ErrorMessage></Panel>;
  if (!assessment) {
    return (
      <>
        <Heading title="Day-1 Assignment" description="Your first task at Olentra." />
        <Panel><EmptyState icon={ClipboardList} title="No assignment yet" description="Once you’ve accepted your offer, the Olentra team will send your Day-1 assignment here and by email." /></Panel>
      </>
    );
  }

  if (gated) {
    return (
      <>
        <Heading title={assessment.title} description="Your Day-1 assignment is waiting for you." />
        {!assessment.submitted && !assessment.reviewed && <Countdown dueAt={assessment.dueAt} />}
        <HandbookLockNotice status={handbook} action="open your assignment brief and hand in your work" />
      </>
    );
  }
  const set = (field) => (event) => { setSaved(false); setForm({ ...values, [field]: event.target.value }); };
  async function submit(event) {
    event.preventDefault();
    await action.run(() => commands.submitAssessment(values), async () => { setForm(null); setSaved(true); await query.refresh(); });
  }
  const locked = assessment.reviewed;

  return (
    <>
      <Heading title={assessment.title} description={`Sent ${when(assessment.sentAt)}. You have 24 hours to hand in three links.`} />
      {/* After handing in, the clock shows again while there's time left (for example after an extension). */}
      {!locked && (!submission || Date.parse(assessment.dueAt) > Date.now()) && <Countdown dueAt={assessment.dueAt} handedIn={Boolean(submission)} />}
      {submission && (
        <Notice tone={locked ? "blue" : "green"}>
          <div>
            <strong><CheckCircle2 size={16} className={own.inlineIcon} /> {locked ? "Reviewed by the Olentra team" : "Handed in"}{submission.late ? " (after the deadline)" : ""}</strong>
            <p>{locked ? "Your assignment has been reviewed. The next steps will come from the Olentra team." : `We received your links on ${when(submission.submittedAt)}. You can update them below until we review your work${Date.parse(assessment.dueAt) > Date.now() ? `; updates before ${when(assessment.dueAt)} count as on time` : ""}.`}</p>
          </div>
        </Notice>
      )}
      <div className={own.layout}>
        <Panel className={own.brief}>
          <Markdown>{assessment.brief}</Markdown>
        </Panel>
        <div className={own.side}>
          <Panel>
            <h2 className={own.sideTitle}>Before you hand in</h2>
            <p className={own.hint}>A quick self-check (just for you).</p>
            <ul className={own.checklist}>
              {CHECKLIST.map((item) => (
                <li key={item}>
                  <label>
                    <input type="checkbox" checked={checked.has(item)} onChange={() => setChecked((current) => { const next = new Set(current); if (next.has(item)) next.delete(item); else next.add(item); return next; })} />
                    {item}
                  </label>
                </li>
              ))}
            </ul>
          </Panel>
          <Panel>
            <h2 className={own.sideTitle}>{submission ? "Your hand-in" : "Hand in your work"}</h2>
            <form className={styles.form} onSubmit={submit}>
              <fieldset className={styles.fieldset} disabled={locked || action.busy}>
                <label className={styles.field}><span className={own.label}><PlayCircle size={14} /> Video link</span>
                  <input type="url" inputMode="url" required placeholder="https://www.loom.com/share/… or YouTube (unlisted) / Google Drive" value={values.videoUrl} onChange={set("videoUrl")} />
                  <small className={own.hint}>Make sure anyone with the link can view it.</small>
                </label>
                <label className={styles.field}><span className={own.label}><Globe size={14} /> Live website link</span>
                  <input type="url" inputMode="url" required placeholder="https://your-site.vercel.app" value={values.liveUrl} onChange={set("liveUrl")} />
                </label>
                <label className={styles.field}><span className={own.label}><Github size={14} /> Public GitHub repository</span>
                  <input type="url" inputMode="url" required placeholder="https://github.com/your-name/your-repo" value={values.repoUrl} onChange={set("repoUrl")} />
                </label>
                <label className={styles.field}><span className={own.label}>Notes (optional)</span>
                  <textarea rows={3} maxLength={3000} placeholder="Anything we should know: test credentials, known issues, what you’d improve next…" value={values.notes} onChange={set("notes")} />
                </label>
              </fieldset>
              <ErrorMessage>{action.error}</ErrorMessage>
              {saved && <p className={own.saved} role="status"><CheckCircle2 size={15} /> Saved. We’ve emailed you a confirmation.</p>}
              {!locked && (
                <Button type="submit" busy={action.busy} disabled={action.busy}>
                  <Send size={15} /> {submission ? "Update my hand-in" : "Hand in my assignment"}
                </Button>
              )}
            </form>
          </Panel>
        </div>
      </div>
    </>
  );
}
