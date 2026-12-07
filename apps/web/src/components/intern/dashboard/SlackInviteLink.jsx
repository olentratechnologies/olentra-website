"use client";

import { useId, useState } from "react";
import { CircleAlert, Info, Link2, Save } from "lucide-react";
import { useDashboard } from "./DashboardProvider";
import { Button, Modal, Panel } from "./DashboardUI";
import { SlackSwitchRow } from "./SlackParts";
import {
  SLACK_INVITE_LINK_HELP, SLACK_LINK_DAYS, slackAddDays, slackCount, slackDateTime, slackErrorText, slackInviteLinkValid, slackLinkStatus, slackToday,
} from "@/lib/intern/slack-status.mjs";
import common from "./pages.module.css";
import quidlo from "./quidlo.module.css";
import styles from "./slack.module.css";

/**
 * Setup tab → Invite link: the workspace invite link from Slack, the day it stops working, and the
 * switch that emails it to interns by itself. `invite` is `slack.overview`'s; the parent keys this
 * card by `invite.updatedOn`, so the form starts again from the saved values after every save.
 */
export default function SlackInviteLink({ invite }) {
  const { commands, notify } = useDashboard();
  const linkId = useId(), dateId = useId(), noteId = useId();
  const today = slackToday();
  const savedLink = invite.inviteLink || "";
  const savedDate = invite.expiresOn || "";
  // A new link lasts 30 days unless it was changed in Slack, so that's the suggested date.
  const suggested = slackAddDays(today, SLACK_LINK_DAYS);
  const [link, setLink] = useState(savedLink);
  const [expiresOn, setExpiresOn] = useState(savedDate || suggested);
  const [dateTouched, setDateTouched] = useState(false);
  const [auto, setAuto] = useState(Boolean(invite.autoInvite));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);

  const status = slackLinkStatus(invite);
  const trimmed = link.trim();
  const autoOn = Boolean(trimmed) && auto;
  const waiting = Number(invite.notInvited) || 0;
  const dirty = trimmed !== savedLink || (Boolean(trimmed) && expiresOn !== savedDate) || autoOn !== Boolean(invite.autoInvite);
  const removing = Boolean(savedLink) && !trimmed;
  // Whether saving now would start emails straight away: a working link and a server that can send.
  const sendsNow = Boolean(trimmed) && expiresOn >= today && invite.emailEnabled !== false;

  function changeLink(value) {
    setLink(value);
    setError("");
    // Until the date is picked by hand it follows the link: the saved date for the saved link, else 30 days from today.
    if (!dateTouched) setExpiresOn(value.trim() && value.trim() === savedLink && savedDate ? savedDate : suggested);
  }

  async function save(confirmed = false) {
    if (busy) return;
    if (trimmed && !slackInviteLinkValid(trimmed)) { setError(SLACK_INVITE_LINK_HELP); return; }
    if (trimmed && !expiresOn) { setError("Enter the date the invite link stops working. Slack shows it under Edit link settings."); return; }
    // Turning automatic invites on emails everyone waiting straight away, so ask first.
    if (!confirmed && autoOn && !invite.autoInvite && waiting > 0 && sendsNow) { setConfirming(true); return; }
    setBusy(true);
    setError("");
    try {
      const result = await commands.saveSlackSettings({ inviteLink: trimmed, expiresOn: trimmed ? expiresOn : "", autoInvite: autoOn });
      setConfirming(false);
      if (!result.ok) { setError(slackErrorText(result, "Couldn’t save the invite link.")); return; }
      const autoChanged = autoOn !== Boolean(invite.autoInvite);
      const working = result.data?.status === "valid" || result.data?.status === "expiring";
      notify([
        removing ? "Removed the Slack invite link." : trimmed !== savedLink ? "Saved the new Slack invite link." : "Saved the Slack invite settings.",
        autoChanged ? (!autoOn ? "Automatic invite emails are off." : working ? "Interns who should be in Slack get it by email within a few minutes." : "Automatic invite emails start once the link works.") : "",
      ].filter(Boolean).join(" "));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel aria-busy={busy}>
      <div className={styles.panelHead}>
        <h2><Link2 size={18} aria-hidden="true" /> Invite link</h2>
        <span className={styles.linkStatus} data-tone={status.tone}>{status.label}</span>
      </div>
      <p className={styles.hint}>
        Interns join the Olentra workspace with Slack’s invite link. Slack’s Pro plan doesn’t let the portal invite people itself,
        so paste the link here: the portal emails it to interns and shows it on their portal home page until they join.
      </p>
      <div className={styles.howItWorks}>
        <Info size={16} aria-hidden="true" />
        <ol>
          <li>In Slack, open the workspace menu, choose <strong>Invite people</strong>, then <strong>Copy invite link</strong>.</li>
          <li><strong>Edit link settings</strong> there shows when it stops working. A link lasts 30 days and works for up to 400 people, so make a new one when it runs out.</li>
          <li>Anyone with the link can join the workspace, so the portal only sends it to interns who should be in Slack.</li>
        </ol>
      </div>
      <p className={styles.linkState} data-tone={status.tone}>
        {status.tone !== "ok" && <CircleAlert size={15} aria-hidden="true" />}
        <span>{status.text}</span>
      </p>
      <div className={styles.inviteForm}>
        <label className={common.field} htmlFor={linkId}>
          Invite link
          <input
            id={linkId}
            type="url"
            inputMode="url"
            value={link}
            placeholder="https://join.slack.com/t/…/shared_invite/…"
            autoComplete="off"
            spellCheck={false}
            className={styles.linkInput}
            onChange={(event) => changeLink(event.target.value)}
            disabled={busy}
            aria-describedby={noteId}
          />
        </label>
        <label className={common.field} htmlFor={dateId}>
          Stops working after
          <input
            id={dateId}
            type="date"
            value={trimmed ? expiresOn : ""}
            min={today}
            max={slackAddDays(today, 365)}
            className={styles.dateInput}
            onChange={(event) => { setExpiresOn(event.target.value); setDateTouched(true); setError(""); }}
            disabled={busy || !trimmed}
          />
        </label>
      </div>
      <p className={styles.fieldNote} id={noteId} aria-live="polite">
        {removing
          ? <><strong>Saving removes the invite link.</strong> Invite emails stop, and interns stop seeing it, until you add a new one.</>
          : trimmed && trimmed !== savedLink
            ? `New links last ${SLACK_LINK_DAYS} days unless you changed that in Slack, so the date is set ${SLACK_LINK_DAYS} days from today. Change it if Slack shows another date.`
            : "Only admins see the full link here."}
      </p>
      <SlackSwitchRow
        label="Email the link automatically"
        help={trimmed
          ? "When this is on, every couple of minutes the portal emails the link to interns who should be in Slack and haven’t been sent this link yet, once each. Saving a new link sends it once more to everyone still waiting. Test accounts never get it automatically."
          : "Add an invite link first. When this is on, the portal emails the link to interns who should be in Slack, once each."}
        checked={autoOn}
        onChange={(next) => { setAuto(next); setError(""); }}
        disabled={busy || !trimmed}
      />
      <p className={styles.waitingLine}>
        {waiting > 0
          ? <><b>{slackCount(waiting, "intern")}</b> would get it now. They should be in Slack and haven’t been sent this link yet.</>
          : "Every intern who should be in Slack has joined or been sent the invite."}
      </p>
      {invite.emailEnabled === false && (
        <p className={styles.planNote}>
          <CircleAlert size={15} aria-hidden="true" />
          <span>This server can’t send email, so invite emails won’t go out. Interns still see the link on their portal home page.</span>
        </p>
      )}
      {error && <p className={`${common.error} ${styles.formError}`} role="alert">{error}</p>}
      <div className={styles.inviteFoot}>
        <small className={styles.readLine}>
          {invite.updatedOn ? `Last saved by ${invite.updatedByName || "an admin"}, ${slackDateTime(invite.updatedOn)}.` : "Not saved yet."}
        </small>
        <Button onClick={() => void save()} disabled={busy || !dirty}><Save size={15} /> {busy ? "Saving…" : removing ? "Remove link" : "Save"}</Button>
      </div>
      {confirming && (
        <Modal
          open
          onOpenChange={(open) => { if (!open && !busy) setConfirming(false); }}
          title={`Email the invite to ${slackCount(waiting, "intern")} now?`}
          description="Turning on automatic invites sends the link straight away to everyone who should be in Slack and hasn’t been sent it."
        >
          <ul className={styles.confirmList}>
            <li>{slackCount(waiting, "intern")} {waiting === 1 ? "gets" : "get"} an email with a <strong>Join Olentra on Slack</strong> button within a few minutes.</li>
            <li>After that, the portal emails it once to each new intern who should be in Slack.</li>
            <li>Nobody gets it twice from the switch. You can still resend it to someone from the Interns tab.</li>
          </ul>
          <div className={quidlo.dialogActions}>
            <Button variant="ghost" onClick={() => setConfirming(false)} disabled={busy}>Cancel</Button>
            <Button onClick={() => void save(true)} disabled={busy}><Save size={15} /> {busy ? "Saving…" : "Turn on and save"}</Button>
          </div>
        </Modal>
      )}
    </Panel>
  );
}
