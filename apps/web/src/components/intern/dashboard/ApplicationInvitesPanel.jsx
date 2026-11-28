"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Ban, Check, Copy, Link2, MessageCircle, Plus, RefreshCw, Share2 } from "lucide-react";
import { useInternship } from "@/components/intern/InternshipProvider";
import { DEFAULT_INVITE_DAYS, INVITE_EXPIRY_DAYS, formatInviteExpiry, inviteShareMessage, whatsappShareUrl } from "@/data/custom-email-templates.mjs";
import { useInternQuery, useInternSearch } from "../useInternQuery";
import { Button, Modal, Panel, SearchBox } from "./DashboardUI";
import QueryStatus from "./QueryStatus";
import styles from "./custom-email.module.css";

const STATUS_LABELS = { queued: "Queued", sent: "Sent", used: "Applied", expired: "Expired", revoked: "Revoked" };
const STATUS_ORDER = ["sent", "used", "queued", "expired", "revoked"];
const NO_INVITES = [];
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const EMPTY_FORM = { email: "", name: "", days: DEFAULT_INVITE_DAYS };
const isActive = invite => invite.status === "queued" || invite.status === "sent";

function dateTime(value) {
  if (!value) return "—";
  return new Date(value).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
}

function errorText(error, fallback) {
  return typeof error === "string" ? error : error?.message || fallback;
}

/** Personal application links (emailed or generated to share), with who applied and a way to cancel a link. */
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
  const firstVersion = useRef(false);

  // Generate-link dialog: a form first, then the new link to copy or share.
  const [dialogOpen, setDialogOpen] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [creating, setCreating] = useState(false);
  const [dialogError, setDialogError] = useState("");
  const [existingInvite, setExistingInvite] = useState(null);
  const [generated, setGenerated] = useState(null);
  const [copied, setCopied] = useState(false);
  const linkInput = useRef(null);
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  // Refresh as an invite campaign is sent, so new links and their statuses appear.
  useEffect(() => {
    if (!firstVersion.current) { firstVersion.current = true; return; }
    void refresh();
  }, [version, refresh]);

  const counts = useMemo(() => {
    const totals = {};
    for (const invite of invites) totals[invite.status] = (totals[invite.status] || 0) + 1;
    return STATUS_ORDER.filter(status => totals[status]).map(status => `${totals[status]} ${STATUS_LABELS[status].toLowerCase()}`);
  }, [invites]);

  function openGenerate() {
    setForm(EMPTY_FORM);
    setGenerated(null);
    setDialogError("");
    setExistingInvite(null);
    setCopied(false);
    setDialogOpen(true);
  }

  function showLink(data) {
    setGenerated({ url: data.url, name: data.invite?.name || "", email: data.invite?.email || "", expiresAt: data.invite?.expiresAt });
    setCopied(false);
    setDialogError("");
    setExistingInvite(null);
    setDialogOpen(true);
  }

  async function generate(event) {
    event.preventDefault();
    const email = form.email.trim().toLowerCase();
    if (!EMAIL_RE.test(email)) { setDialogError("Enter the invitee's email address."); return; }
    setCreating(true);
    setDialogError("");
    setExistingInvite(null);
    try {
      const result = await commands.createApplicationInvite({ email, name: form.name.trim(), inviteDays: form.days });
      if (result.ok) { showLink(result.data); await refresh(); return; }
      setDialogError(errorText(result.error, "The invite link could not be created."));
      // Offer a fresh link on the invite they already have instead of a second invite.
      if (result.errorCode === "CONFLICT") {
        const lookup = await commands.listApplicationInvites?.({ search: email });
        const list = lookup?.ok ? lookup.data : invites;
        setExistingInvite((list || []).find(invite => invite.email === email && isActive(invite)) || null);
      }
    } finally {
      setCreating(false);
    }
  }

  async function reissue(invite) {
    setBusyId(invite.id);
    setError("");
    setDialogError("");
    try {
      const result = await commands.reissueApplicationInvite(invite.id);
      if (result.ok) showLink(result.data);
      else if (dialogOpen) setDialogError(errorText(result.error, "A new link could not be created."));
      else setError(errorText(result.error, "A new link could not be created."));
      await refresh();
    } finally {
      setBusyId("");
    }
  }

  async function copyLink() {
    if (!generated) return;
    try {
      await navigator.clipboard.writeText(generated.url);
      setCopied(true);
    } catch {
      // Clipboard blocked: select the link so it can be copied by hand.
      linkInput.current?.select();
    }
  }

  async function shareLink() {
    if (!generated) return;
    try { await navigator.share({ title: "Olentra internship invitation", text: inviteShareMessage(generated) }); }
    catch { /* the share sheet was closed */ }
  }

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
          <p>Personal links, emailed with the “Invite to apply” template or generated here to share on WhatsApp. Each link works once, only for the invited email address.</p>
        </div>
      </div>
      <div className={styles.invitesTools}>
        <SearchBox value={search} onChange={setSearch} placeholder="Search by email..." />
        <Button onClick={openGenerate}><Plus size={15} />Generate link</Button>
      </div>
    </div>
    <QueryStatus query={query} label="invites" compact />
    {error && <p className={styles.error} role="alert">{error}</p>}
    {!query.loading && !query.error && (invites.length ? <>
      {counts.length > 0 && <p className={styles.invitesSummary}>{counts.join(" · ")}{invites.length >= 200 ? " · newest 200 shown" : ""}</p>}
      <div className={styles.invitesTableWrap}>
        <table className={styles.invitesTable}>
          <thead><tr><th scope="col">Invitee</th><th scope="col">Sent</th><th scope="col">Expires</th><th scope="col">Status</th><th scope="col"><span className={styles.srOnly}>Actions</span></th></tr></thead>
          <tbody>
            {invites.map(invite => <tr key={invite.id}>
              <td>
                <strong>{invite.name || invite.email}</strong>
                {invite.name && <span>{invite.email}</span>}
                <span className={styles.inviteSource} data-source={invite.source}>{invite.source === "link" ? "Shared link" : "Email"}</span>
              </td>
              <td>{dateTime(invite.sentAt)}</td>
              <td>{dateTime(invite.expiresAt)}</td>
              <td>
                <span className={styles.inviteStatus} data-status={invite.status}>{STATUS_LABELS[invite.status] || invite.status}</span>
                {invite.status === "used" && invite.applicationId && <Link className={styles.inviteLink} href={`/intern/dashboard/applications/${encodeURIComponent(invite.applicationId)}`}>View application</Link>}
              </td>
              <td className={styles.inviteActions}>
                {isActive(invite) && (confirmingId === invite.id
                  ? <span className={styles.revokeConfirm}>
                    <span>Revoke this link?</span>
                    <Button variant="danger" disabled={busyId === invite.id} onClick={() => void revoke(invite.id)}>{busyId === invite.id ? "Revoking…" : "Revoke"}</Button>
                    <Button variant="ghost" disabled={busyId === invite.id} onClick={() => setConfirmingId("")}>Keep</Button>
                  </span>
                  : <span className={styles.revokeConfirm}>
                    <Button variant="ghost" disabled={busyId === invite.id} onClick={() => void reissue(invite)} title="Make a new link to copy or share. The previous link stops working." aria-label={`New link for ${invite.email}`}><RefreshCw size={14} />{busyId === invite.id ? "Creating…" : "New link"}</Button>
                    <Button variant="ghost" onClick={() => setConfirmingId(invite.id)} aria-label={`Revoke the invite for ${invite.email}`}><Ban size={14} />Revoke</Button>
                  </span>)}
              </td>
            </tr>)}
          </tbody>
        </table>
      </div>
    </> : <p className={styles.helper}>{debouncedSearch ? "No invites match this email." : "No invites yet. Generate a link to share, or email invites with the “Invite to apply (personal link)” template above."}</p>)}

    <Modal
      open={dialogOpen}
      onOpenChange={setDialogOpen}
      title={generated ? "Invite link ready" : "Generate an invite link"}
      description={generated ? `For ${generated.email}. It works once${formatInviteExpiry(generated.expiresAt) ? ` and expires ${formatInviteExpiry(generated.expiresAt)}` : ""}.` : "Create a personal application link to share on WhatsApp or anywhere else. No email is sent."}
    >
      {generated ? <div className={styles.linkResult}>
        <label className={styles.field}>
          Personal link
          <input ref={linkInput} readOnly value={generated.url} onFocus={event => event.currentTarget.select()} />
        </label>
        <div className={styles.shareRow}>
          <Button onClick={() => void copyLink()}>{copied ? <><Check size={15} />Copied</> : <><Copy size={15} />Copy link</>}</Button>
          <a className={styles.whatsappButton} href={whatsappShareUrl(generated)} target="_blank" rel="noopener noreferrer"><MessageCircle size={15} />Share on WhatsApp</a>
          {canShare && <Button variant="secondary" onClick={() => void shareLink()}><Share2 size={15} />Share…</Button>}
        </div>
        <p className={styles.inviteNote}>This link is shown only once. Copy it now. If it gets lost, use <strong>New link</strong> on the invite: the old link then stops working. The invitee must apply with {generated.email}.</p>
        <div className={styles.dialogActions}><Button variant="ghost" onClick={() => setDialogOpen(false)}>Done</Button></div>
      </div> : <form className={styles.form} onSubmit={generate}>
        <label className={styles.field}>
          Invitee email
          <input type="email" required maxLength={254} value={form.email} onChange={event => setForm(current => ({ ...current, email: event.target.value }))} placeholder="name@example.com" autoComplete="off" />
          <span className={styles.fieldHint}>The link only works for an application from this address.</span>
        </label>
        <label className={styles.field}>
          Name (optional)
          <input maxLength={120} value={form.name} onChange={event => setForm(current => ({ ...current, name: event.target.value }))} placeholder="Used in the share message and the form" autoComplete="off" />
        </label>
        <label className={styles.field}>
          Link expires in
          <select value={form.days} onChange={event => setForm(current => ({ ...current, days: Number(event.target.value) }))}>
            {INVITE_EXPIRY_DAYS.map(days => <option key={days} value={days}>{days} days</option>)}
          </select>
        </label>
        {dialogError && <p className={styles.error} role="alert">{dialogError}</p>}
        {existingInvite && <Button variant="secondary" disabled={busyId === existingInvite.id} onClick={() => void reissue(existingInvite)}><RefreshCw size={14} />New link for the existing invite</Button>}
        <div className={styles.dialogActions}>
          <Button variant="ghost" onClick={() => setDialogOpen(false)}>Cancel</Button>
          <Button type="submit" disabled={creating}><Link2 size={15} />{creating ? "Creating…" : "Generate link"}</Button>
        </div>
      </form>}
    </Modal>
  </Panel>;
}
