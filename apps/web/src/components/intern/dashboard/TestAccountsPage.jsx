"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Copy, ExternalLink, Eye, FlaskConical, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { useInternQuery, useInternSearch } from "../useInternQuery";
import QueryStatus from "./QueryStatus";
import { Button, EmptyState, Modal, PageHeader, Panel, SearchBox, StatusBadge } from "./DashboardUI";
import { ScheduleBadge, ScheduleBanner, ScheduleEntry, useScheduleView, useScope } from "./ScheduleSplit";
import { scheduleLabel } from "@/lib/intern/schedule-split.mjs";
import { viewAsHref } from "@/lib/intern/view-as.mjs";
import { ownTabSignInLink } from "@/lib/intern-client.mjs";
import common from "./pages.module.css";
import offerStyles from "./offers.module.css";
import styles from "./test-accounts.module.css";

const day = (iso) => (iso ? new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso).toLocaleDateString("en-IN", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" }) : "—");
const errorText = (result, fallback) => (typeof result.error === "string" ? result.error : fallback);

/**
 * Test accounts: pretend applicants and interns for trying the whole journey, exactly as a real
 * intern experiences it. Full-time and Part-time are worked on separately, like the other pages.
 */
export default function TestAccountsPage() {
  const { account } = useDashboard();
  const [view, chooseView] = useScheduleView();
  const isAdmin = account?.role === "company" && account?.staffRole === "admin";
  if (!isAdmin) return <div className={common.page}><PageHeader title="Test accounts" description="Only admins can manage test accounts." /></div>;
  if (!view) {
    return (
      <div className={common.page}>
        <ScheduleEntry
          title="Test accounts"
          description="Pretend applicants and interns for testing the whole journey end to end. They never appear in real lists, counts or bulk actions."
          noun="test accounts"
          method="testAccount.list"
          totalOf={(data) => data?.total}
          details={(data) => [
            ["can open the portal", (data.items || []).filter((item) => item.canOpenPortal).length],
            ["joined", (data.items || []).filter((item) => item.stage === "Joined").length],
          ]}
          onChoose={chooseView}
        />
      </div>
    );
  }
  return <TestAccountsWorkspace key={view} view={view} chooseView={chooseView} />;
}

function TestAccountsWorkspace({ view, chooseView }) {
  // This page's batch (top bar) and schedule, for every list and bulk action below.
  const scoped = useScope(view).params;
  const { testMode, setTestMode } = useDashboard();
  const [search, setSearch] = useState("");
  const term = useInternSearch(search).trim().toLowerCase();
  const [opening, setOpening] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const query = useInternQuery("testAccount.list", scoped);
  const data = query.data;
  const items = useMemo(() => (data?.items || []).filter((item) => !term || `${item.name} ${item.email} ${item.stage}`.toLowerCase().includes(term)), [data, term]);
  const addHref = `/intern/dashboard/applications/test-application${view === "all" ? "" : `?schedule=${view}`}`;
  return (
    <div className={common.page}>
      <ScheduleBanner view={view} noun="test accounts" onChoose={chooseView} />
      <PageHeader
        title={view === "all" ? "Test accounts" : `${scheduleLabel(view)} test accounts`}
        description="Apply, select, send an offer, accept it, onboard, read the handbook, join projects, teams and the test meeting, and get a certificate, exactly like a real intern. They get the same emails at their own address and never reach real interns."
      >
        <Link className={common.button} href={addHref}><Plus size={16} /> Add test account</Link>
        {!testMode && <Button variant="secondary" onClick={() => setTestMode(true)}><FlaskConical size={16} /> Turn on Test mode</Button>}
      </PageHeader>
      <Panel className={styles.howTo}>
        <h2><FlaskConical size={17} /> Testing end to end</h2>
        <ol>
          <li><strong>Add a test account</strong> with an inbox you can read. Use +aliases, e.g. <code>you+test1@gmail.com</code>. Each email can apply once.</li>
          <li><strong>Turn on Test mode</strong> (top bar). Every page (Applications, Offers, Assignments, Handbook, Interns, Projects, Teams, Attendance, Certificates) then shows and acts on test accounts only, bulk actions included.</li>
          <li><strong>Move it through the stages</strong> like a real applicant: shortlist, interview, select, send the offer.</li>
          <li><strong>Open portal</strong> once it&apos;s Selected to be the intern: accept the offer, onboard, sign the handbook, join the test meeting.</li>
          <li><strong>Delete</strong> it when you&apos;re done. Everything about it goes, and its email can be used again.</li>
        </ol>
      </Panel>
      <Panel aria-busy={query.loading || query.refreshing}>
        <div className={common.toolbar}>
          <SearchBox value={search} onChange={setSearch} placeholder="Search test accounts..." />
          <Button variant="ghost" onClick={() => void query.refresh()}><RefreshCw size={14} /> Refresh</Button>
        </div>
        <QueryStatus query={query} label="test accounts" />
        {data && !items.length ? (
          <EmptyState title={search ? "No test accounts match" : "No test accounts yet"} description={search ? "Try another search." : "Add one with the real application form to start testing."} />
        ) : (
          <div className={common.tableWrap}>
            <table className={common.table}>
              <thead><tr><th>Test account</th><th>Stage</th><th>Progress</th><th>Created</th><th><span className={common.srOnly}>Actions</span></th></tr></thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.applicationId}>
                    <td><span className={styles.cellStack}><strong>{item.name} {view === "all" && <ScheduleBadge schedule={item.scheduleId} />}</strong><small>{item.email}</small></span></td>
                    <td><span className={styles.cellStack}><StatusBadge status={item.stage} />{item.internship && <small>{day(item.internship.startOn)} – {day(item.internship.endOn)}</small>}</span></td>
                    <td>
                      <span className={styles.checks}>
                        <span data-on={item.checks.account}>Portal account</span>
                        <span data-on={item.checks.handbook}>Handbook</span>
                        <span data-on={item.checks.attendance === "Registered"} title={item.checks.attendance || "Not registered"}>Attendance</span>
                        <span data-on={item.checks.certificate}>Certificate</span>
                      </span>
                    </td>
                    <td><span className={styles.cellStack}>{day(item.appliedOn)}{item.createdBy && <small>by {item.createdBy}</small>}</span></td>
                    <td>
                      <span className={styles.actions}>
                        <Link className={`${common.button} ${common.ghost}`} href={`/intern/dashboard/applications/${encodeURIComponent(item.applicationId)}`}><Eye size={14} /> View</Link>
                        <Button variant="ghost" onClick={() => setOpening(item)} disabled={!item.canOpenPortal} title={item.canOpenPortal ? "Use the intern portal as this test account" : "The portal opens once the application is Selected, like for real applicants"}><ExternalLink size={14} /> Open portal</Button>
                        {item.canOpenPortal && <a className={common.button} href={viewAsHref(item.applicationId)} target="_blank" rel="noopener noreferrer" title="See their portal without signing in as them. Nothing can be changed."><Eye size={14} aria-hidden="true" /> View only</a>}
                        <Button variant="ghost" onClick={() => setDeleting(item)}><Trash2 size={14} /> Delete</Button>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      {opening && <OpenPortalDialog item={opening} onClose={() => setOpening(null)} />}
      {deleting && <DeleteDialog item={deleting} onClose={() => setDeleting(null)} onDeleted={async () => { setDeleting(null); await query.refresh(); }} />}
    </div>
  );
}

/**
 * A one-time sign-in link (15 minutes) for this test account. It opens in a new tab with its own
 * sign-in (ownTabSignInLink), so the admin stays signed in in every other tab.
 */
function OpenPortalDialog({ item, onClose }) {
  const { commands, notify } = useDashboard();
  const [link, setLink] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function create() {
    setBusy(true); setError("");
    try {
      const result = await commands.openTestAccountPortal(item.applicationId);
      if (!result.ok) { setError(errorText(result, "Couldn't create the sign-in link.")); return; }
      setLink(ownTabSignInLink(result.data.url));
    } finally { setBusy(false); }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(link); notify("Link copied. It works once, for 15 minutes."); } catch { notify("Couldn't copy. Open it with the button instead."); }
  }
  return (
    <Modal open onOpenChange={(open) => { if (!open) onClose(); }} title={`Open the portal as ${item.name}`} description="You'll use the intern portal exactly as this test account sees it. It opens in a new tab with its own sign-in, so you stay signed in as admin here. Other links you open in new tabs from there use your admin sign-in.">
      {!link ? (
        <>
          {error && <p className={styles.error}>{error}</p>}
          <div className={offerStyles.reminderActions}>
            <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
            <Button onClick={() => void create()} disabled={busy}>{busy ? "Creating link…" : "Create sign-in link"}</Button>
          </div>
        </>
      ) : (
        <>
          <p className={styles.muted}>The link works once, for 15 minutes. To test on a phone or in a private window, copy it instead.</p>
          <div className={offerStyles.reminderActions}>
            <Button variant="ghost" onClick={() => void copy()}><Copy size={14} /> Copy link</Button>
            <a className={common.button} href={link} target="_blank" rel="noopener noreferrer" onClick={() => setTimeout(onClose, 300)}><ExternalLink size={15} /> Open portal in a new tab</a>
          </div>
        </>
      )}
    </Modal>
  );
}

function DeleteDialog({ item, onClose, onDeleted }) {
  const { commands, notify } = useDashboard();
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  async function remove() {
    setBusy(true);
    try {
      const result = await commands.deleteTestAccount({ applicationId: item.applicationId, confirmEmail: confirm });
      if (!result.ok) { notify(errorText(result, "Couldn't delete the test account.")); return; }
      notify(result.data.notes?.length ? `Deleted. ${result.data.notes.join(" ")}` : `Deleted ${item.name}. The email can be used again.`);
      await onDeleted();
    } finally { setBusy(false); }
  }
  return (
    <Modal open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title={`Delete ${item.name}?`} description="Everything about this test account goes: application, offer, portal account, onboarding, handbook, tasks, team places, attendance and its Zoom registration, and certificate. This can't be undone.">
      <div className={styles.form}>
        <label>Type <strong>{item.email}</strong> to confirm<input value={confirm} onChange={(event) => setConfirm(event.target.value)} autoComplete="off" /></label>
      </div>
      <div className={offerStyles.reminderActions}>
        <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="danger" onClick={() => void remove()} disabled={busy || confirm.trim().toLowerCase() !== item.email.toLowerCase()}>{busy ? "Deleting…" : "Delete test account"}</Button>
      </div>
    </Modal>
  );
}
