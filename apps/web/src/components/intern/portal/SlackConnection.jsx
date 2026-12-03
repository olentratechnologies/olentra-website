"use client";

import { ExternalLink, Hash, Mail, Slack } from "lucide-react";
import { useInternship } from "@/components/intern/InternshipProvider";
import { slackPortalView } from "@/lib/intern/slack-status.mjs";
import { Notice, Panel } from "./PortalUI";
import styles from "./portal.module.css";

/** The email the intern should join Slack with: their application's, which the portal matches on. */
function useSignupEmail() {
  const { my, account } = useInternship();
  return my.application?.email || account?.email || "";
}

/**
 * Dashboard: "Join our Slack" with the invite link while they should join, a note while the invite
 * is on its way, or "Your Slack channels" once they're in. Only the intern's own snapshot is used.
 */
export function SlackPortalCard() {
  const { data } = useInternship();
  const email = useSignupEmail();
  const view = slackPortalView(data?.slackIntegration);
  if (!view) return null;

  if (view.kind === "waiting") {
    return (
      <Notice>
        <div>
          <strong><Mail size={13} aria-hidden="true" /> Your Slack invite is on its way</strong>
          <p>The Olentra team works together on Slack. We’ll email you an invite to the workspace{email ? ` at ${email}` : ""} soon. Join with that address so we can add you to your channels.</p>
        </div>
      </Notice>
    );
  }

  if (view.kind === "join") {
    return (
      <Panel className={`${styles.sectionGap} ${styles.slackPanel} ${styles.slackCard}`} aria-labelledby="slack-join">
        <span className={styles.slackMark} aria-hidden="true"><Slack size={22} /></span>
        <div className={styles.slackText}>
          <h2 id="slack-join">Join our Slack</h2>
          <p>The Olentra team works together on Slack: announcements, your role’s channels and quick questions to your mentors.</p>
          <p className={styles.slackNote}>
            {email ? <>Sign up with <strong>{email}</strong> so we can add you to your channels.</> : "Sign up with the email address you applied with, so we can add you to your channels."}
            {view.expiresText ? ` This invite works until ${view.expiresText}.` : ""}
          </p>
        </div>
        <a className={`${styles.button} ${styles.slackAction}`} href={view.inviteUrl} target="_blank" rel="noreferrer">
          Join Olentra on Slack <ExternalLink size={14} aria-hidden="true" />
        </a>
      </Panel>
    );
  }

  return (
    <Panel className={`${styles.sectionGap} ${styles.slackPanel}`} aria-labelledby="slack-channels">
      <div className={styles.panelHeader}>
        <h2 id="slack-channels" className={styles.slackHeading}><Slack size={16} aria-hidden="true" /> Your Slack channels</h2>
        {view.workspaceUrl && (
          <a className={`${styles.button} ${styles.secondary}`} href={view.workspaceUrl} target="_blank" rel="noreferrer">
            Open Slack <ExternalLink size={14} aria-hidden="true" />
          </a>
        )}
      </div>
      <p className={styles.slackIntro}>
        You’re in the Olentra Slack workspace{view.name ? <> as <strong>{view.name}</strong></> : ""}.
        {view.channels.length ? " These are the channels we added you to:" : " Your channels will show here once we’ve added you to them."}
      </p>
      {view.channels.length > 0 && (
        <ul className={styles.slackChannels}>
          {view.channels.map((channel) => (
            <li key={channel.name}>
              {channel.url
                ? <a href={channel.url} target="_blank" rel="noreferrer"><Hash size={13} aria-hidden="true" />{channel.name.replace(/^#/, "")}</a>
                : <span><Hash size={13} aria-hidden="true" />{channel.name.replace(/^#/, "")}</span>}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

/** Profile → Connected accounts: the Slack row, "Connected as …" or "Not joined yet". Null when Slack is off. */
export function SlackAccountRow() {
  const { data } = useInternship();
  const email = useSignupEmail();
  const view = slackPortalView(data?.slackIntegration);
  if (!view) return null;
  return (
    <div className={styles.accountRow}>
      <span className={styles.accountIcon} aria-hidden="true"><Slack size={20} /></span>
      <div className={styles.accountText}>
        <strong>Slack</strong>
        <p>
          {view.kind === "member"
            ? <>Connected as <strong>{view.name || "your Slack account"}</strong>. We add you to your channels in the Olentra workspace.</>
            : view.kind === "join"
              ? <>Not joined yet. Join the Olentra workspace{email ? <> with <strong>{email}</strong></> : ""} so we can add you to your channels.</>
              : <>Not joined yet. Your invite is on its way by email{email ? <> to <strong>{email}</strong></> : ""}.</>}
        </p>
      </div>
      {view.kind === "member" && view.workspaceUrl && (
        <div className={styles.accountAction}>
          <a className={`${styles.button} ${styles.ghost}`} href={view.workspaceUrl} target="_blank" rel="noreferrer">Open Slack <ExternalLink size={13} aria-hidden="true" /></a>
        </div>
      )}
      {view.kind === "join" && (
        <div className={styles.accountAction}>
          <a className={styles.button} href={view.inviteUrl} target="_blank" rel="noreferrer">Join Slack <ExternalLink size={13} aria-hidden="true" /></a>
        </div>
      )}
    </div>
  );
}

/** Whether the Slack row has anything to show, so Connected accounts can appear without GitHub. */
export function useSlackAccountVisible() {
  const { data } = useInternship();
  return Boolean(slackPortalView(data?.slackIntegration));
}
