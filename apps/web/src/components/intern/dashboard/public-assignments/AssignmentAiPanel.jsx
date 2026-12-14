"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, CircleSlash, EyeOff, RotateCcw, Sparkles, TriangleAlert } from "lucide-react";
import { AiRecommendationBadge, Button, Panel } from "../DashboardUI";
import applicant from "../applicant.module.css";
import styles from "../ai-review.module.css";

export const READINESS_DIMENSIONS = [
  { id: "requirements", label: "Requirements coverage", weight: "30%" },
  { id: "codeQuality", label: "Code quality & structure", weight: "25%" },
  { id: "engineering", label: "Engineering practices", weight: "20%" },
  { id: "deployment", label: "Deployment & reliability", weight: "15%" },
  { id: "communication", label: "Communication & docs", weight: "10%" },
];
const when = (value) => (value ? new Date(value).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "");

function Bar({ label, hint, score, reason }) {
  return (
    <div title={reason || undefined}>
      <dt>{label}{hint ? <small> · {hint}</small> : null}</dt>
      <dd><span className={styles.bar} aria-hidden="true"><span style={{ width: `${(score || 0) * 10}%` }} /></span>{Number(score ?? 0).toFixed(0)}/10</dd>
    </div>
  );
}
function Fact({ ok, warn, children }) {
  const Icon = warn ? TriangleAlert : ok ? CheckCircle2 : CircleSlash;
  return <li className={styles.fact} data-tone={warn ? "warn" : ok ? "ok" : "no"}><Icon size={14} aria-hidden="true" />{children}</li>;
}

/**
 * The AI's assessment of one public-assignment hand-in: an enterprise-readiness score and level, what it
 * read (verified in code), per-criterion reasons and what it could not check. Suggestions only: the
 * reviewer still scores every criterion and decides.
 */
export default function AssignmentAiPanel({ item, review, refresh, canRescore, commands, notify }) {
  const [busy, setBusy] = useState(false);
  const pending = review?.status === "pending";
  useEffect(() => {
    if (!pending) return undefined;
    const timer = setInterval(() => { void refresh(); }, 5000);
    return () => clearInterval(timer);
  }, [pending, refresh]);

  async function rescore() {
    if (busy) return;
    setBusy(true);
    try {
      const result = await commands.publicAssignmentCommand("publicAssignment.aiRerun", { ids: [item.id] });
      if (!result.ok) { notify(typeof result.error === "string" ? result.error : result.error?.message || "Couldn’t queue the AI score."); return; }
      notify(result.data?.queued ? "AI scoring queued. It reads the repository and live site, usually within two minutes." : "Nothing has been handed in to score.");
      void refresh();
    } finally { setBusy(false); }
  }

  const outcome = review?.outcome;
  const result = outcome?.result;
  const facts = outcome?.facts;
  if (!item.submission) return null;
  return (
    <Panel className={styles.panel} aria-labelledby={`ai-${item.id}`} aria-busy={pending}>
      <div className={styles.heading}>
        <h2 id={`ai-${item.id}`} className={applicant.panelHeading}><Sparkles size={17} /> AI enterprise-readiness score</h2>
        {canRescore && review && (
          <Button variant={review.status === "none" ? "primary" : "ghost"} onClick={() => void rescore()} disabled={busy || pending}>
            {review.status === "none" ? <Sparkles size={14} /> : <RotateCcw size={14} />}
            {pending ? "Scoring…" : busy ? "Queuing…" : review.status === "none" ? "Get AI score" : "Re-score"}
          </Button>
        )}
      </div>
      {!review && <p className={styles.muted}>Loading the AI score…</p>}
      {review?.status === "none" && <p className={styles.muted}>Not scored yet. New hand-ins are scored automatically; use Get AI score for this one.</p>}
      {pending && <p className={styles.muted} role="status">{review.step ? `${review.step}…` : "Waiting in the queue…"}{review.error ? ` (${review.error})` : ""}</p>}
      {outcome && !pending && <>
        <div className={styles.summaryRow}>
          <div className={styles.score}>{typeof outcome.score === "number" ? <><strong>{outcome.score.toFixed(1)}</strong><span>/ 10</span></> : <strong>—</strong>}</div>
          <div className={styles.summaryText}>
            <AiRecommendationBadge application={{ aiRecommendation: outcome.readiness }} />
            {outcome.reason && <p className={styles.reason}>{outcome.reason}</p>}
            {result?.summary && <p>{result.summary}</p>}
          </div>
        </div>
        {result?.dimensions && <dl className={styles.criteria}>
          {READINESS_DIMENSIONS.map((dimension) => <Bar key={dimension.id} label={dimension.label} hint={dimension.weight} score={result.dimensions[dimension.id]?.score} reason={result.dimensions[dimension.id]?.reason} />)}
        </dl>}
        {result && <div className={styles.columns}>
          {result.strengths?.length > 0 && <div><h3>Strengths</h3><ul>{result.strengths.map((text, index) => <li key={index}>{text}</li>)}</ul></div>}
          {result.concerns?.length > 0 && <div><h3>Concerns</h3><ul>{result.concerns.map((text, index) => <li key={index}>{text}</li>)}</ul></div>}
        </div>}
        {result?.criteria && <details className={styles.details}>
          <summary>Assignment criteria, with reasons</summary>
          <dl className={styles.criteria}>
            {(item.criteria || []).map((criterion) => <Bar key={criterion.id} label={criterion.label} hint={outcome.suggestions?.[criterion.id] ? `suggests ${outcome.suggestions[criterion.id]}/5` : ""} score={result.criteria[criterion.id]?.score} reason={result.criteria[criterion.id]?.reason} />)}
          </dl>
          <ul className={styles.reasons}>{(item.criteria || []).filter((criterion) => result.criteria[criterion.id]?.reason).map((criterion) => <li key={criterion.id}><strong>{criterion.label}:</strong> {result.criteria[criterion.id].reason}</li>)}</ul>
        </details>}
        {facts && <details className={styles.details} open={!result}>
          <summary>What the AI read (checked in code)</summary>
          <ul className={styles.facts}>
            {facts.repo?.ok ? <>
              <Fact ok>Repository read: {facts.repo.files} files ({facts.repo.sourceFiles} source); {facts.repo.filesRead} sent to the AI{facts.repo.languages?.length ? ` · ${facts.repo.languages.join(", ")}` : ""}</Fact>
              <Fact ok={facts.repo.readme}>README {facts.repo.readme ? "present" : "missing"}</Fact>
              <Fact ok={facts.repo.bunElysia}>Bun + Elysia backend {facts.repo.bunElysia ? "found" : "not found"}</Fact>
              <Fact ok={facts.repo.three}>Three.js / React Three Fiber {facts.repo.three ? "found" : "not found"}</Fact>
              <Fact ok={facts.repo.email}>Email library {facts.repo.email ? "found" : "not found"}</Fact>
              <Fact ok={facts.repo.tests}>Tests {facts.repo.tests ? "found" : "none"}</Fact>
              {facts.repo.envCommitted && <Fact warn>.env with values committed: secrets may be exposed</Fact>}
            </> : <Fact>{facts.repo?.reason || "The repository could not be read"}</Fact>}
            {facts.site && (facts.site.ok
              ? <Fact ok>Live site answered HTTP {facts.site.status} in {facts.site.ms} ms{facts.site.title ? ` (“${facts.site.title}”)` : ""}{facts.site.three ? " · Three.js found in its code" : " · no Three.js found in its code"}</Fact>
              : <Fact>{facts.site.reason}</Fact>)}
            {outcome.copyOf && <Fact warn>{outcome.copyOf.percent}% of source files identical to {outcome.copyOf.name}’s hand-in</Fact>}
          </ul>
          {facts.notChecked?.length > 0 && <p className={styles.notChecked}><EyeOff size={14} aria-hidden="true" /> Not checked by the AI: {facts.notChecked.join("; ")}. Open the site{facts.video ? " and watch the video" : ""} before deciding.</p>}
        </details>}
        <p className={styles.meta}>
          {result ? `Confidence ${Math.round(result.confidence * 100)}%` : ""}
          {review.completedAt ? ` · ${when(review.completedAt)}` : ""}
          {outcome.model ? ` · ${outcome.model}` : ""}
        </p>
        <p className={styles.disclaimer}>AI suggestion: open the site and repository, then score and decide yourself.</p>
      </>}
    </Panel>
  );
}
