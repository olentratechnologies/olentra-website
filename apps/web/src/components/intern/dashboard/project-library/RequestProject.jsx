"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Sparkles } from "lucide-react";
import { useDashboard } from "../DashboardProvider";
import { useInternQuery } from "../../useInternQuery";
import { Button, Pill, SkeletonRows, kitStyles } from "../kit";
import { Modal } from "../DashboardUI";
import { ageLabel } from "@/lib/intern/project-library-model.mjs";
import { SkillChips } from "./parts";
import styles from "./project-library.module.css";

/** How a request's status reads to staff, and its colour. */
export const REQUEST_STATUS = {
  queued: ["Waiting to send", "neutral"], sent: ["Sent to the agents", "blue"], routed: ["Director routed it", "blue"], researching: ["Researching", "blue"],
  writing: ["Planner writing", "blue"], ready: ["Ready for review", "green"], stalled: ["Stalled", "warning"], assigned: ["Assigned", "green"],
  rejected: ["Project rejected", "neutral"], failed: ["Failed", "danger"], cancelled: ["Cancelled", "neutral"],
};
const WORKING = ["queued", "sent", "routed", "researching", "writing"];
export const RequestStatusPill = ({ status }) => <Pill tone={REQUEST_STATUS[status]?.[1] || "neutral"}>{REQUEST_STATUS[status]?.[0] || status}</Pill>;

/** Who is working on the request now, in plain words. */
function stageLine(request) {
  const lead = request.category?.leadName || "a category lead";
  switch (request.status) {
    case "queued": return "The portal is waking the agents.";
    case "sent": return `Waiting for the ${request.directorName} to pick it up.`;
    case "routed": return request.category ? `The ${request.directorName} gave it to the ${lead}.` : `The ${request.directorName} is choosing a category.`;
    case "researching": return `The ${request.category ? lead : "category lead"} is researching online.`;
    case "writing": return `The ${request.plannerName} is writing the project.`;
    case "ready": return "The project is waiting for your review.";
    case "stalled": return request.history?.at(-1)?.note || "The agents haven't finished it.";
    case "failed": return request.lastError || "The request failed.";
    default: return request.history?.at(-1)?.note || "";
  }
}

/**
 * On an intern with no project: ask the agents for one (pick a research category for their role and a
 * length), then follow it until the project is ready to review and assign. Staff see this with
 * projects.manage and interns.read; approving and assigning also needs tasks.manage.
 */
export function ProjectRequestCard({ applicationId, internName, canRequest, canAssign }) {
  const { commands, notify } = useDashboard();
  const list = useInternQuery("projectRequest.list", { applicationId, status: "all", pageSize: 5 }, { enabled: Boolean(applicationId) });
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const latest = list.data?.items?.[0] || null;
  const working = latest && WORKING.includes(latest.status);

  // Agents report progress in the background; check again every 20 seconds while they work.
  useEffect(() => {
    if (!working) return undefined;
    const timer = setInterval(() => { void list.refresh(); }, 20_000);
    return () => clearInterval(timer);
  }, [working, list]);

  async function run(method, done) {
    setBusy(true);
    const result = await commands.programCommand(method, { id: latest.id });
    setBusy(false);
    if (!result.ok) { notify(result.error || "That didn't work. Try again."); return; }
    notify(done);
    await list.refresh();
  }

  if (list.error && !list.data) return <p className={styles.error} role="alert">{list.error}</p>;
  if (!list.data) return <SkeletonRows rows={1} />;
  const open = latest && ["queued", "sent", "routed", "researching", "writing", "ready", "stalled"].includes(latest.status);

  return (
    <section className={styles.requestCard} aria-label="Project request">
      {latest ? (
        <>
          <div className={styles.requestHead}>
            <strong><Sparkles size={14} aria-hidden="true" /> {latest.category?.label || "Director's choice"} · {latest.lengthDays} days</strong>
            <RequestStatusPill status={latest.status} />
          </div>
          <p className={styles.summary}>{stageLine(latest)}</p>
          <span className={styles.host}>{latest.connectionLabel} · requested {ageLabel(latest.createdAt)}{latest.requestedBy ? ` by ${latest.requestedBy.name}` : " automatically"}</span>
          <div className={styles.footer} style={{ justifyContent: "flex-start" }}>
            {latest.status === "ready" && latest.libraryId && (
              <Link className={kitStyles.button} data-variant="primary" href={`/intern/dashboard/project-library?tab=review&open=${encodeURIComponent(latest.libraryId)}`}>{canAssign ? "Review and assign" : "Review the project"}</Link>
            )}
            {canRequest && ["failed", "stalled"].includes(latest.status) && <Button onClick={() => run("projectRequest.retry", "Sent to the agents again.")} disabled={busy}>Retry</Button>}
            {canRequest && open && latest.status !== "ready" && <Button variant="ghost" onClick={() => run("projectRequest.cancel", "Request cancelled.")} disabled={busy}>Cancel request</Button>}
            {canRequest && !open && <Button onClick={() => setAsking(true)}>Request another project</Button>}
          </div>
        </>
      ) : (
        <div className={styles.requestHead}>
          <span className={styles.summary}>Nothing in the library fits? Ask the agents to research a project for {internName || "this intern"}.</span>
          {canRequest && <Button icon={Sparkles} onClick={() => setAsking(true)}>Request a project</Button>}
        </div>
      )}
      {asking && <RequestProjectDialog applicationId={applicationId} internName={internName} onClose={() => setAsking(false)} onCreated={() => list.refresh()} />}
    </section>
  );
}

/** Pick a research category for the intern's role and a length, see exactly what the agents will see, and send. */
export function RequestProjectDialog({ applicationId, internName, onClose, onCreated }) {
  const { commands, notify } = useDashboard();
  const query = useInternQuery("projectRequest.options", { applicationId });
  const data = query.data;
  const [categoryId, setCategoryId] = useState("");
  const [length, setLength] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const connected = useMemo(() => (data?.groups || []).filter((group) => group.connected), [data]);
  const lengthDays = length ?? data?.length?.default ?? 14;
  const chosen = (data?.groups || []).flatMap((group) => group.categories.map((category) => ({ ...category, group }))).find((category) => category.id === categoryId);

  async function send(event) {
    event.preventDefault();
    setBusy(true); setError("");
    const result = await commands.programCommand("projectRequest.create", { applicationId, categoryId, lengthDays: Number(lengthDays) });
    setBusy(false);
    if (!result.ok) { setError(result.error || "The request couldn't be sent."); return; }
    notify(`Sent to ${chosen?.group.label || "the agents"}. You'll be notified when the project is ready to review.`);
    onCreated?.();
    onClose();
  }

  return (
    <Modal open onOpenChange={(next) => { if (!next) onClose(); }} title="Request a project from the agents"
      description={`Choose what the agents should research for ${internName || "this intern"}. The category's lead researches online, the Program Director checks the idea and the Planner writes one project for you to review.`}>
      <form className={styles.editor} onSubmit={send}>
        {!data && !query.error && <SkeletonRows rows={4} />}
        {query.error && <p className={styles.error} role="alert">{query.error}</p>}
        {data && !data.eligible && <p className={styles.noMatch}>{data.why}</p>}
        {data && data.eligible && <>
          {data.fits > 0 && (
            <p className={styles.warnings}>{data.fits} approved library {data.fits === 1 ? "project already fits" : "projects already fit"} this intern{data.best ? ` (best: "${data.best.title}", score ${data.best.score})` : ""}. Assigning one is faster than a new request: use "Assign from library" on their profile.</p>
          )}
          <label className={styles.field}>Research category for {data.intern.programName}
            <select className={styles.select} required value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
              <option value="" disabled>Choose a category…</option>
              {data.groups.map((group) => (
                <optgroup key={group.connectionId} label={`${group.label}${group.connected ? "" : " (not connected yet)"}`}>
                  {group.categories.map((category) => <option key={category.id} value={category.id} disabled={!group.connected}>{category.label}</option>)}
                </optgroup>
              ))}
            </select>
          </label>
          {chosen && <p className={styles.summary}>{chosen.description}{chosen.leadName ? ` Researched by the ${chosen.leadName}.` : ""}</p>}
          {!connected.length && <p className={styles.noMatch}>{data.groups.length ? data.groups.map((group) => `${group.label}: ${group.why}`).join(" ") : "No Paperclip program writes projects for this role yet. An admin can add one in Project library → Categories."}</p>}
          <label className={styles.field}>Project length (days)
            <input type="number" min={data.length.min} max={data.length.max} required value={lengthDays} onChange={(event) => setLength(event.target.value === "" ? "" : Number(event.target.value))} />
            <span className={styles.host}>{data.length.min} to {data.length.max} days{data.brief.daysLeft !== null ? `; ${data.brief.daysLeft} days of internship left` : ""}.</span>
          </label>
          <section className={styles.section}>
            <h3>What the agents will see</h3>
            <p className={styles.summary}>{data.intern.programName} · {data.brief.schedule === "part_time" ? "part-time" : "full-time"} · {lengthDays} days{data.brief.internshipLengthDays ? ` · internship of about ${data.brief.internshipLengthDays} days` : ""}. No name, email, college or résumé.</p>
            {data.brief.skills.length ? <SkillChips skills={data.brief.skills} /> : <span className={styles.host}>No skills on their application; the agents work from the role alone.</span>}
          </section>
          <span className={styles.host}>{data.capLeft} of today's requests left for this role.</span>
        </>}
        {error && <p className={styles.error} role="alert">{error}</p>}
        <div className={styles.footer}>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" icon={Sparkles} disabled={busy || !data?.eligible || !categoryId || !chosen?.group.connected || !(Number(lengthDays) >= (data?.length.min ?? 7) && Number(lengthDays) <= (data?.length.max ?? 0))}>Send to the agents</Button>
        </div>
      </form>
    </Modal>
  );
}
