"use client";

import { useId } from "react";
import { CircleAlert, Lock } from "lucide-react";
import { slackTargetLabel } from "@/lib/intern/slack-status.mjs";
import common from "./pages.module.css";
import settings from "./settings.module.css";
import styles from "./slack.module.css";

/** A labelled on/off switch for the Slack dialogs, styled like the other dashboard switches. */
export function SlackSwitchRow({ label, help, checked, onChange, disabled = false }) {
  const labelId = useId(), helpId = useId();
  return (
    <div className={styles.switchRow}>
      <span>
        <strong id={labelId}>{label}</strong>
        {help && <small id={helpId}>{help}</small>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={Boolean(checked)}
        aria-labelledby={labelId}
        aria-describedby={help ? helpId : undefined}
        className={`${settings.switch} ${styles.switch}`}
        disabled={disabled}
        onClick={() => onChange(!checked)}
      >
        <span />
      </button>
    </div>
  );
}

/**
 * A channel (#name) or user group (@handle) on an access rule. One the app can't use shows a
 * warning, with the reason as its tooltip (the rule card also lists the reasons as text).
 */
export function SlackTargetChip({ target, kind, isPrivate = false }) {
  const label = slackTargetLabel(kind, target.name);
  return (
    <span className={styles.chip} data-kind={kind} data-problem={target.problem ? "true" : undefined} title={target.problem || (label === target.name ? undefined : target.id)}>
      {target.problem ? <CircleAlert size={12} aria-hidden="true" /> : isPrivate ? <Lock size={11} aria-hidden="true" /> : null}
      {label}
      {isPrivate && <span className={common.srOnly}> (private)</span>}
    </span>
  );
}
