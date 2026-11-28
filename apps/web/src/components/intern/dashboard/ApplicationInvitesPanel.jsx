"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Ban, Link2 } from "lucide-react";
import { useInternship } from "@/components/intern/InternshipProvider";
import { useInternQuery, useInternSearch } from "../useInternQuery";
import { Button, Panel, SearchBox } from "./DashboardUI";
import QueryStatus from "./QueryStatus";
import styles from "./custom-email.module.css";

const STATUS_LABELS = { queued: "Queued", sent: "Sent", used: "Applied", expired: "Expired", revoked: "Revoked" };
const STATUS_ORDER = ["sent", "used", "queued", "expired", "revoked"];
const NO_INVITES = [];

function dateTime(value) {
  if (!value) return "—";
  return new Date(value).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
}

function errorText(error, fallback) {
  return typeof error === "string" ? error : error?.message || fallback;
}

/** Personal application links sent from Custom email, with who applied and a way to cancel a link. */
export default function ApplicationInvitesPanel({ version }) {
  const { commands } = useInternship();
  const [search, setSearch] = useState("");
  const debouncedSearch = useInternSearch(search.trim().toLowerCase());
  const query = useInternQuery("invite.list", debouncedSearch ? { search: debouncedSearch } : {});
  const invites = query.data || NO_INVITES;
  const { refresh } = query;
  const [confirmingId, setConfirmingId] = useState("");
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const firstVersion = useRef(true);

  // Refresh as an invite campaign is sent, so new links and their statuses appear.
  useEffect(() => {
    if (firstVersion.current) { firstVersion.current = false; return; }
    void refresh();
  }, [version, refresh]);

  const counts = useMemo(() => {
    const totals = {};
    for (const invite of invites) totals[invite.status] = (totals[invite.status] || 0) + 1;
    return STATUS_ORDER.filter(status => totals[status]).map(status => `${totals[status]} ${STATUS_LABELS[status].toLowerCase()}`);
  }, [invites]);

  async function revoke(id) {
    setBusyId(id);
    setError("");
    try {
      const result = await commands.revokeApplicationInvite(id);
      if (!result.ok) setError(errorText(result.error, "The invite could not be revoked."));
      await refresh();
    } finally {
      setBusyId("");
      setConfirmingId("");
    }
  }

  return <Panel className={styles.invitesPanel} aria-labelledby="invites-title">
    <div className={styles.invitesHeading}>
      <div className={styles.panelHeading}>
        <span className={styles.headingIcon}><Link2 size={18} /></span>
        <div>
          <h2 id="invites-title">Application invites</h2>
          <p>Personal links sent with the “Invite to apply” template. Each link works once, only for the invited email address.</p>
        </div>
      </div>
      <SearchBox value={search} onChange={setSearch} placeholder="Search by email..." />
    </div>
    <QueryStatus query={query} label="invites" compact />
    {error && <p className={styles.error} role="alert">{error}</p>}
    {!query.loading && !query.error && (invites.length ? <>
      {counts.length > 0 && <p className={styles.invitesSummary}>{counts.join(" · ")}{invites.length >= 200 ? " · newest 200 shown" : ""}</p>}
      <div className={styles.invitesTableWrap}>
        <table className={styles.invitesTable}>
          <thead><tr><th scope="col">Invitee</th><th scope="col">Sent</th><th scope="col">Expires</th><th scope="col">Status</th><th scope="col"><span className={styles.srOnly}>Actions</span></th></tr></thead>
          <tbody>
            {invites.map(invite => {
              const active = invite.status === "queued" || invite.status === "sent";
              return <tr key={invite.id}>
                <td><strong>{invite.name || invite.email}</strong>{invite.name && <span>{invite.email}</span>}</td>
                <td>{dateTime(invite.sentAt)}</td>
                <td>{dateTime(invite.expiresAt)}</td>
                <td>
                  <span className={styles.inviteStatus} data-status={invite.status}>{STATUS_LABELS[invite.status] || invite.status}</span>
                  {invite.status === "used" && invite.applicationId && <Link className={styles.inviteLink} href={`/intern/dashboard/applications/${encodeURIComponent(invite.applicationId)}`}>View application</Link>}
                </td>
                <td className={styles.inviteActions}>
                  {active && (confirmingId === invite.id
                    ? <span className={styles.revokeConfirm}>
                      <span>Revoke this link?</span>
                      <Button variant="danger" disabled={busyId === invite.id} onClick={() => void revoke(invite.id)}>{busyId === invite.id ? "Revoking…" : "Revoke"}</Button>
                      <Button variant="ghost" disabled={busyId === invite.id} onClick={() => setConfirmingId("")}>Keep</Button>
                    </span>
                    : <Button variant="ghost" onClick={() => setConfirmingId(invite.id)} aria-label={`Revoke the invite for ${invite.email}`}><Ban size={14} />Revoke</Button>)}
                </td>
              </tr>;
            })}
          </tbody>
        </table>
      </div>
    </> : <p className={styles.helper}>{debouncedSearch ? "No invites match this email." : "No invites yet. Choose “Invite to apply (personal link)” above to send some."}</p>)}
  </Panel>;
}
