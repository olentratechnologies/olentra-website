"use client";

import { useState } from "react";
import { KitProvider, Segmented, useUrlParam } from "../dashboard/kit";

/** The status tabs, kept in the address bar as ?status= (so the home page can link straight to "Changes requested"). */
const STATUS_TABS = [
  { value: "all", label: "All", status: null },
  { value: "review", label: "Under review", status: "Submitted" },
  { value: "changes", label: "Changes requested", status: "Changes requested" },
  { value: "approved", label: "Approved", status: "Approved" },
];
import Link from "next/link";
import {
  ArrowRight,
  Download,
  ExternalLink,
  FileClock,
  FileText,
  Upload,
} from "lucide-react";
import { useInternship } from "@/components/intern/InternshipProvider";
import { SubmitWorkModal } from "./PortalProjects";
import { useHandbookStatus } from "./HandbookStatus";
import { latestSubmission, submissionLinks, submissionStatus, workTitle } from "@/lib/intern/project-work.mjs";
import {
  Button,
  EmptyState,
  ErrorMessage,
  Heading,
  Loading,
  Modal,
  Notice,
  Panel,
  Status,
  WorkGate,
  formatDate,
  useAction,
} from "./PortalUI";
import styles from "./portal.module.css";

export default function PortalSubmissions() {
  const { ready, my } = useInternship();
  const handbook = useHandbookStatus();
  const [tabParam, setTab] = useUrlParam("status", "all", 12);
  const tab = STATUS_TABS.find((item) => item.value === tabParam) || STATUS_TABS[0];
  const filter = tab.status || "all";
  // The open submission is in the address bar (?submission=), so a refresh or a shared link reopens it.
  const [selectedId, setSelectedId] = useUrlParam("submission", "", 60);
  const [revision, setRevision] = useState(null);
  const action = useAction();
  if (!ready) return <Loading />;
  const tasks = new Map((my.tasks || []).map((task) => [task.id, task]));
  const projects = new Map(
    (my.projects || []).map((project) => [project.id, project]),
  );
  const submissions = [...(my.submissions || [])].sort(
    (a, b) =>
      String(b.submittedOn).localeCompare(String(a.submittedOn)) ||
      Number(b.version) - Number(a.version),
  );
  const selected =
    submissions.find((submission) => submission.id === selectedId) || null;
  const setSelected = (submission) => setSelectedId(submission?.id || "");
  const filtered = submissions.filter(
    (submission) => filter === "all" || submission.status === filter,
  );
  const active =
    my.application?.status === "Joined" && my.intern?.status === "Active" && !handbook.locked;
  async function download(id) {
    await action.run(async () => {
      const { downloadAttachment } = await import(
        "@/lib/intern-attachments.mjs"
      );
      await downloadAttachment(id);
      return { ok: true };
    });
  }
  const selectedTask = selected ? tasks.get(selected.taskId) : null;
  // Only the newest version can be revised, or changed while it waits for a review.
  const editable = active && selected && selected.id === latestSubmission(submissions, selected.taskId)?.id && ["Changes requested", "Under review"].includes(selectedTask?.status);

  return (
    <>
      <Heading
        title="My Submissions"
        description="Your work, mentor feedback, and every step forward."
      />
      <WorkGate>
        <Panel>
          <div className={styles.panelHeader}>
            <h2>Submission history</h2>
            <span className={styles.muted}>{submissions.length} in total</span>
          </div>
          {submissions.length > 0 && (
            <div className={styles.taskTabs}>
              <KitProvider>
                <Segmented label="Show submissions" value={tab.value} onChange={setTab} items={STATUS_TABS.map((item) => ({ value: item.value, label: item.label, count: submissions.filter((entry) => !item.status || entry.status === item.status).length }))} />
              </KitProvider>
            </div>
          )}
          <ErrorMessage>{action.error}</ErrorMessage>
          {filtered.length ? (
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Work</th>
                    <th>Version</th>
                    <th>Submitted on</th>
                    <th>Status</th>
                    <th>Details</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((submission) => {
                    const task = tasks.get(submission.taskId);
                    return (
                      <tr key={submission.id}>
                        <td>
                          <button
                            className={styles.tablePerson}
                            onClick={() => setSelected(submission)}
                          >
                            <span className={styles.taskCheck}>
                              <FileText size={17} />
                            </span>
                            <span>
                              <strong>
                                {workTitle(task)}
                              </strong>
                              <small>
                                {projects.get(task?.projectId)?.name ||
                                  "Your project"}
                              </small>
                            </span>
                          </button>
                        </td>
                        <td>
                          <span className={styles.versionBadge}>
                            v{submission.version}
                          </span>
                        </td>
                        <td>{formatDate(submission.submittedOn)}</td>
                        <td>
                          <Status value={submissionStatus(submission)} />
                        </td>
                        <td>
                          <Button
                            variant="ghost"
                            onClick={() => {
                              action.setError("");
                              setSelected(submission);
                            }}
                          >
                            View <ArrowRight size={13} />
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState
              icon={FileClock}
              title={
                filter === "all"
                  ? "Your work will shine here"
                  : "No matching submissions"
              }
              description={
                filter === "all"
                  ? "Open a project and submit your work when it’s ready. Everything you send appears here."
                  : "Try another submission status."
              }
            >
              {filter === "all" && (
                <Link href="/intern/portal/projects" className={styles.button}>
                  Explore my projects <ArrowRight size={14} />
                </Link>
              )}
            </EmptyState>
          )}
        </Panel>
      </WorkGate>
      <Modal
        open={Boolean(selected)}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
        title={workTitle(selectedTask, "Submission details")}
        description={
          selected
            ? `Version ${selected.version} · Submitted ${formatDate(selected.submittedOn)}${selected.late ? " (late)" : ""}`
            : "Review your submitted work and mentor feedback."
        }
      >
        {selected && (
          <>
            <div className={styles.modalToolbar}>
              <Status value={submissionStatus(selected)} />
              <span>{projects.get(selectedTask?.projectId)?.name}</span>
            </div>
            <ErrorMessage>{action.error}</ErrorMessage>
            {selected.notes && <>
              <h3 className={styles.subheading}>Your submission notes</h3>
              <p className={styles.submissionNotes}>{selected.notes}</p>
            </>}
            <div className={styles.actions}>
              {submissionLinks(selected).map((link) => (
                <a
                  key={link.url}
                  className={`${styles.button} ${styles.secondary}`}
                  href={link.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {link.label} <ExternalLink size={14} />
                </a>
              ))}
              {selected.attachmentId && (
                <Button
                  variant="secondary"
                  busy={action.busy}
                  disabled={action.busy}
                  onClick={() => download(selected.attachmentId)}
                >
                  <Download size={14} />
                  Download attachment
                </Button>
              )}
            </div>
            {selected.feedback ? (
              <Notice tone={selected.status === "Approved" ? "green" : "blue"}>
                <div>
                  <strong>Mentor feedback</strong>
                  <p>{selected.feedback}</p>
                  {selected.reviewedOn && (
                    <small>Reviewed {formatDate(selected.reviewedOn)}</small>
                  )}
                </div>
              </Notice>
            ) : (
              <Notice>
                {selected.status === "Replaced" ? "You replaced this version with a newer one before it was reviewed." : selected.status === "Submitted" ? "Your mentor will review your work and share feedback here." : "Your mentor left no written feedback."}
              </Notice>
            )}
            {editable && (
              <div className={styles.formActions}>
                <Button
                  onClick={() => {
                    setRevision(selectedTask);
                    setSelected(null);
                  }}
                >
                  <Upload size={14} />
                  {selectedTask.status === "Under review" ? "Change submission" : "Submit a revision"}
                </Button>
              </div>
            )}
          </>
        )}
      </Modal>
      {revision && active && (
        <SubmitWorkModal
          key={revision.id}
          task={revision}
          latest={latestSubmission(submissions, revision.id)}
          onClose={() => setRevision(null)}
        />
      )}
    </>
  );
}
