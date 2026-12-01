"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, CheckCircle2, ChevronDown, Info, PenLine, Printer, ScrollText } from "lucide-react";
import { useInternship } from "@/components/intern/InternshipProvider";
import { useInternQuery } from "@/components/intern/useInternQuery";
import HandbookContent, { handbookOutline } from "@/components/intern/HandbookContent";
import { Button, EmptyState, ErrorMessage, Heading, Loading, Panel } from "./PortalUI";
import { useHandbookStatus } from "./HandbookStatus";
import { burstFrom } from "@/lib/confetti.mjs";
import styles from "./handbook.module.css";

const when = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) + " IST" : "");
const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" }) : "");
const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

/** Prints only the handbook: a hidden frame with the page's styles and the article, nothing else. */
function printArticle(node, title) {
  if (!node) return;
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  document.body.appendChild(frame);
  const styles = [...document.querySelectorAll('link[rel="stylesheet"], style')].map((element) => element.outerHTML).join("");
  frame.onload = () => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 1000);
  };
  const doc = frame.contentDocument;
  doc.open();
  doc.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>${styles}<style>body{margin:0;padding:24px;background:#fff;color:#000}</style></head><body>${node.outerHTML}</body></html>`);
  doc.close();
}
const minutes = (body) => Math.max(1, Math.round(String(body || "").split(/\s+/).filter(Boolean).length / 200));

/** The intern's handbook(s): read, then acknowledge with their typed name. */
export default function PortalHandbook() {
  const { ready } = useInternship();
  const query = useInternQuery("handbook.mine", {});
  const status = useHandbookStatus();
  const [activeId, setActiveId] = useState(null);
  const handbooks = useMemo(() => query.data?.handbooks || [], [query.data]);
  const active = handbooks.find((item) => item.id === activeId) || handbooks.find((item) => item.needsAck) || handbooks[0] || null;
  const { refresh } = query;
  const statusRefresh = status.refresh;
  const refreshAll = useCallback(async () => { await Promise.all([refresh(), statusRefresh()]); }, [refresh, statusRefresh]);

  if (!ready || (query.loading && !query.data)) return <Loading />;
  if (query.error && !query.data) return <Panel><ErrorMessage>{typeof query.error === "string" ? query.error : "We couldn’t load the handbook. Refresh to try again."}</ErrorMessage></Panel>;
  if (!active) {
    return (
      <>
        <Heading title="Intern Handbook" description="How the Olentra internship works and what we expect from you." />
        <Panel><EmptyState icon={BookOpen} title="No handbook yet" description="Once you’ve accepted your offer, the Olentra Intern Handbook appears here. Read it before you start any work." /></Panel>
      </>
    );
  }
  return (
    <>
      <Heading title="Intern Handbook" description="How the Olentra internship works and what we expect from you. Please read it before you start, then confirm at the end." />
      {handbooks.length > 1 && (
        <div className={styles.tabs} role="tablist" aria-label="Handbooks">
          {handbooks.map((item) => (
            <button key={item.id} type="button" role="tab" aria-selected={item.id === active.id} onClick={() => setActiveId(item.id)}>
              {item.title}
              {item.needsAck ? <span className={styles.tabBadge}>To sign</span> : item.acknowledged ? <CheckCircle2 size={14} aria-label="Acknowledged" /> : null}
            </button>
          ))}
        </div>
      )}
      <HandbookReader key={`${active.id}-${active.version}`} handbook={active} readOnly={Boolean(query.data?.readOnly)} onChanged={refreshAll} />
    </>
  );
}

function HandbookReader({ handbook, readOnly, onChanged }) {
  const { account, commands, notify } = useInternship();
  const [reachedEnd, setReachedEnd] = useState(handbook.readVersion >= handbook.version);
  const [agree, setAgree] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState(0);
  const article = useRef(null);
  const outline = useMemo(() => handbookOutline(handbook.body, handbook.title), [handbook.body, handbook.title]);
  const mustSign = handbook.requireAck && !readOnly;
  const { id, version } = handbook;

  // Opening the page is recorded; a stale page (a new version was just published) reloads.
  useEffect(() => {
    let live = true;
    void commands.markHandbookRead({ id, version }).then((result) => { if (live && !result.ok && result.errorCode === "CONFLICT") void onChanged(); });
    return () => { live = false; };
  }, [commands, id, version, onChanged]);

  useEffect(() => {
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const rect = article.current?.getBoundingClientRect();
        if (!rect) return;
        const value = (window.innerHeight - rect.top) / Math.max(1, rect.height);
        setProgress(Math.min(1, Math.max(0, value)));
      });
    };
    update();
    window.addEventListener("scroll", update, { capture: true, passive: true });
    window.addEventListener("resize", update);
    return () => { cancelAnimationFrame(frame); window.removeEventListener("scroll", update, { capture: true }); window.removeEventListener("resize", update); };
  }, []);

  const onReachEnd = useCallback(async () => {
    if (reachedEnd) return;
    const result = await commands.markHandbookRead({ id, version, end: true });
    if (result.ok) setReachedEnd(true);
    else if (result.errorCode === "CONFLICT") await onChanged();
  }, [commands, id, version, reachedEnd, onChanged]);

  function jump(event, target) {
    event.preventDefault();
    document.getElementById(target)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  async function acknowledge(event) {
    event.preventDefault();
    const trigger = event.nativeEvent?.submitter || event.currentTarget;
    setBusy(true);
    setError("");
    try {
      const result = await commands.acknowledgeHandbook({ id, version, agree, name });
      if (!result.ok) {
        setError(typeof result.error === "string" ? result.error : "We couldn’t record your acknowledgement. Please try again.");
        if (result.errorCode === "CONFLICT") await onChanged();
        return;
      }
      burstFrom(trigger, { count: 70 });
      notify("Thank you! Your acknowledgement is recorded. You’re all set to start.");
      await onChanged();
    } finally { setBusy(false); }
  }

  const ack = handbook.acknowledgement;
  const shown = reachedEnd ? 1 : progress;
  return (
    <div className={styles.reader}>
      <div className={styles.progress} aria-hidden="true"><span style={{ transform: `scaleX(${shown})` }} /></div>
      <div className={styles.meta}>
        <span><ScrollText size={15} /> Version {handbook.version}{handbook.publishedAt ? ` · updated ${day(handbook.publishedAt)}` : ""}</span>
        <span>About {minutes(handbook.body)} min read</span>
        {handbook.acknowledged ? <span className={styles.metaDone}><CheckCircle2 size={15} /> Acknowledged</span>
          : mustSign ? <span className={styles.metaTodo}><PenLine size={15} /> {handbook.status === "Needs re-acknowledging" ? "Please acknowledge the update" : "Please read and acknowledge"}</span>
          : <span><Info size={15} /> For reference</span>}
        <Button variant="secondary" onClick={() => printArticle(article.current, handbook.title)}><Printer size={14} /> Print / save as PDF</Button>
      </div>
      {handbook.changes?.length > 0 && (
        <div className={styles.changes} role="note">
          <strong>What changed since you last acknowledged it</strong>
          <ul>{handbook.changes.map((change) => <li key={change.version}><span>Version {change.version} · {day(change.publishedAt)}</span>{change.note || (change.important ? "Important update." : "Minor edits.")}</li>)}</ul>
        </div>
      )}
      <div className={styles.layout}>
        {outline.length > 1 && (
          <details className={styles.toc} open>
            <summary>Contents <ChevronDown size={14} /></summary>
            <ol>{outline.map((entry, index) => <li key={`${entry.id}-${index}`}><a href={`#${entry.id}`} onClick={(event) => jump(event, entry.id)}>{entry.text}</a></li>)}</ol>
          </details>
        )}
        <article ref={article} className={styles.article}>
          <h1 className={styles.title}>{handbook.title}</h1>
          {handbook.summary && <p className={styles.summary}>{handbook.summary}</p>}
          <HandbookContent body={handbook.body} title={handbook.title} onReachEnd={onReachEnd} />
          {ack && <p className={styles.printSignature}>Acknowledged version {ack.version} on {when(ack.at)} by “{ack.name}”.</p>}
        </article>
      </div>
      {mustSign && (
        <Panel className={styles.ackPanel} data-state={handbook.acknowledged ? "done" : reachedEnd ? "ready" : "waiting"}>
          {handbook.acknowledged ? (
            <div className={styles.ackDone}>
              <CheckCircle2 size={26} />
              <div>
                <strong>You acknowledged this handbook</strong>
                <p>Version {ack?.version} on {when(ack?.at)}, signed as “{ack?.name}”.{ack && ack.version < handbook.version ? ` It has had minor edits since (now version ${handbook.version}); you don’t need to sign again.` : ""}</p>
              </div>
            </div>
          ) : !reachedEnd ? (
            <div className={styles.ackWaiting}>
              <PenLine size={22} />
              <div>
                <strong>Acknowledge the handbook</strong>
                <p>Scroll to the end of the handbook to confirm you’ve read it.</p>
              </div>
            </div>
          ) : (
            <form className={styles.ackForm} onSubmit={acknowledge}>
              <strong className={styles.ackTitle}><PenLine size={18} /> Acknowledge the handbook</strong>
              <label className={styles.ackCheck}>
                <input type="checkbox" checked={agree} onChange={(event) => setAgree(event.target.checked)} disabled={busy} />
                <span>I have read and understood the {handbook.title} (version {handbook.version}) and agree to follow it during my internship.</span>
              </label>
              <label className={styles.ackName}>
                Type your full name to sign
                <input value={name} onChange={(event) => setName(event.target.value)} maxLength={120} autoComplete="name" placeholder={account?.name || "Your full name"} disabled={busy} />
              </label>
              <ErrorMessage>{error}</ErrorMessage>
              <Button type="submit" busy={busy} disabled={busy || !agree || name.trim().length < 2}><CheckCircle2 size={15} /> Acknowledge</Button>
              <small className={styles.ackFine}>We record your name, the version and the time. You can come back and read the handbook any time.</small>
            </form>
          )}
        </Panel>
      )}
    </div>
  );
}
