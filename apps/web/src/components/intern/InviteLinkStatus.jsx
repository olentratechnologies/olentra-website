"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Clock3, Link2Off, MailCheck, RefreshCw } from "lucide-react";
import LoadingIndicator from "@olentra/ui/LoadingIndicator";
import { checkApplicationInvite } from "@/lib/intern-client.mjs";
import styles from "./intern.module.css";

const SUPPORT_EMAIL = "intern.support@olentratechnologies.com";
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/** Invite expiry in the visitor's own time zone. */
export function formatInviteDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
}

/**
 * Checks a personal invite link from Custom email. `invite` is null without a token,
 * { status: "checking" } while it loads, then the server's answer, or "unavailable" / "rateLimited".
 */
export function useApplicationInvite(token) {
  const [invite, setInvite] = useState(() => token ? { status: "checking" } : null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!token) { setInvite(null); return undefined; }
    // A link that was cut off or edited can't be valid, so there's nothing to ask the server.
    if (!TOKEN_RE.test(token)) { setInvite({ status: "invalid" }); return undefined; }
    let cancelled = false;
    setInvite({ status: "checking" });
    checkApplicationInvite(token).then(
      result => { if (!cancelled) setInvite(typeof result?.status === "string" ? result : { status: "invalid" }); },
      error => { if (!cancelled) setInvite({ status: error?.code === "RATE_LIMITED" ? "rateLimited" : "unavailable" }); },
    );
    return () => { cancelled = true; };
  }, [token, attempt]);
  const retry = useCallback(() => setAttempt(value => value + 1), []);
  /** After a submit is refused because the link stopped working. */
  const markUnusable = useCallback(status => setInvite({ status }), []);
  return { invite, retry, markUnusable };
}

const CONTENT = {
  used: {
    icon: MailCheck,
    title: "You've already applied",
    body: () => "This invitation has already been used to submit an application. Check your email for your confirmation and reference ID.",
  },
  expired: {
    icon: Clock3,
    title: "This invite link has expired",
    body: invite => {
      const date = formatInviteDate(invite?.expiresAt);
      return `${date ? `It stopped working on ${date}. ` : ""}If you'd still like to apply, ask our team for a new invitation.`;
    },
  },
  revoked: {
    icon: Link2Off,
    title: "This invite link is no longer active",
    body: () => "The invitation was withdrawn. If you think this is a mistake, contact our team.",
  },
  invalid: {
    icon: Link2Off,
    title: "This invite link isn't valid",
    body: () => "Open the full link from your invitation email. If it still doesn't work, contact our team for a new one.",
  },
  rateLimited: {
    icon: Clock3,
    title: "Please wait a moment",
    body: () => "Too many attempts to open invite links from this network. Wait 15 minutes and open your link again.",
  },
  unavailable: {
    icon: RefreshCw,
    title: "We couldn't open your invitation",
    body: () => "The internship service didn't respond. Check your connection and try again.",
    retry: true,
  },
};

/** Shown instead of the careers page while an invite link is checked, or when it can't be used. */
export default function InviteLinkStatus({ invite, onRetry }) {
  if (!invite || invite.status === "checking") {
    return <section className={`${styles.container} ${styles.inviteStatus}`} data-theme="light" role="status" aria-live="polite">
      <LoadingIndicator label="Opening your invitation…" />
    </section>;
  }
  const content = CONTENT[invite.status] || CONTENT.invalid;
  const Icon = content.icon;
  return <section className={`${styles.container} ${styles.inviteStatus}`} data-theme="light" aria-labelledby="invite-status-title">
    <div className={styles.applicationClosed}>
      <span className={styles.inviteStatusIcon}><Icon size={22} aria-hidden="true" /></span>
      <h1 id="invite-status-title">{content.title}</h1>
      <p>{content.body(invite)}</p>
      <div className={styles.inviteStatusActions}>
        {content.retry && <button type="button" className={styles.primaryButton} onClick={onRetry}>Try again <RefreshCw size={15} aria-hidden="true" /></button>}
        <a className={styles.secondaryButton} href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("Internship invitation link")}`}>Contact intern support</a>
        <Link className={styles.secondaryButton} href="/careers/intern">Internship program <ArrowRight size={15} aria-hidden="true" /></Link>
      </div>
    </div>
  </section>;
}
