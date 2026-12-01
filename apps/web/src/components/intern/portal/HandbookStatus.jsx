"use client";

import Link from "next/link";
import { ArrowRight, BookOpenCheck, LockKeyhole } from "lucide-react";
import { useInternship } from "@/components/intern/InternshipProvider";
import { useInternQuery } from "@/components/intern/useInternQuery";
import styles from "./handbook.module.css";

export const HANDBOOK_HREF = "/intern/portal/handbook";

/**
 * Which handbooks are aimed at this intern and whether any still needs their acknowledgement.
 * `locked` means work (assignment hand-in, onboarding submission, tasks) waits until they sign.
 */
export function useHandbookStatus() {
  const { account } = useInternship();
  const query = useInternQuery("handbook.mine", { peek: true }, { enabled: account?.role === "intern" });
  const handbooks = query.data?.handbooks || [];
  const next = handbooks.find((item) => item.locks) || handbooks.find((item) => item.needsAck) || null;
  return {
    loaded: Boolean(query.data),
    // If the check itself fails, don't hold anything back here; the server still enforces the lock.
    settled: Boolean(query.data) || Boolean(query.error),
    pending: query.data?.pending || 0,
    locked: Boolean(query.data?.locked),
    handbooks,
    next,
    refresh: query.refresh,
  };
}

/** The portal-wide "Action required" strip while a handbook waits for acknowledgement. */
export function HandbookBanner({ status, onOpen }) {
  if (!status.pending || !status.next) return null;
  const again = status.next.status === "Needs re-acknowledging";
  return (
    <div className={styles.banner} role="region" aria-label="Action required">
      <BookOpenCheck size={20} />
      <p>
        <strong>{again ? "The handbook was updated." : "Action required:"}</strong>{" "}
        {again ? `Please review the changes to “${status.next.title}” and acknowledge it again` : `Please read and acknowledge “${status.next.title}” before you start`}
        {status.locked ? ". Your assignment hand-in, onboarding and tasks unlock as soon as you do." : "."}
      </p>
      <Link href={HANDBOOK_HREF} onNavigate={onOpen ? (event) => { event.preventDefault(); onOpen(HANDBOOK_HREF); } : undefined}>
        {again ? "Review changes" : "Read the handbook"} <ArrowRight size={14} />
      </Link>
    </div>
  );
}

/** Shown where work is locked until the handbook is acknowledged. */
export function HandbookLockNotice({ status, action = "hand in work" }) {
  if (!status.locked || !status.next) return null;
  return (
    <div className={styles.lock} role="note">
      <LockKeyhole size={20} />
      <div>
        <strong>Read the handbook first</strong>
        <p>Before you {action}, read “{status.next.title}” and confirm at the end. It takes a few minutes, and this unlocks straight away.</p>
      </div>
      <Link href={HANDBOOK_HREF} className={styles.lockLink}>Read the handbook <ArrowRight size={14} /></Link>
    </div>
  );
}
