"use client";

import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { ShieldCheck } from "lucide-react";
import { useInternship } from "@/components/intern/InternshipProvider";
import { useInternQuery } from "@/components/intern/useInternQuery";
import { Button } from "./PortalUI";
import dashboardStyles from "../dashboard/dashboard.module.css";
import styles from "./activity-notice.module.css";

/** Whether this intern still has to acknowledge how their portal activity is recorded. */
export function useActivityNotice() {
  const { account } = useInternship();
  const query = useInternQuery("activity.notice.get", {}, { enabled: account?.role === "intern" });
  // If the check itself fails, nothing is held back here: the server records nothing until acknowledged.
  return { query, pending: Boolean(query.data && !query.data.acknowledged), retentionDays: query.data?.retentionDays ?? 90 };
}

/** What is recorded, what isn't, why, who sees it and for how long. Shown in the notice and on the Profile page. */
export function ActivityNoticeText({ retentionDays = 90 }) {
  return (
    <div className={styles.text}>
      <section>
        <h3>What is recorded</h3>
        <ul>
          <li>When you sign in and out, and when you are in this portal.</li>
          <li>Whether you are active or idle. You show as idle after 5 minutes without using the mouse, keyboard or screen, or while this tab is hidden.</li>
          <li>Which portal pages you open, and for how long.</li>
          <li>Actions you take here, such as starting a task, submitting work, onboarding steps, acknowledging the handbook, check-ins, and that you sent a message (not what it says).</li>
        </ul>
      </section>
      <section>
        <h3>What is never recorded</h3>
        <p>Keystrokes, screenshots, your camera or microphone, the text of your messages, or anything you do outside this portal.</p>
      </section>
      <section>
        <h3>Why</h3>
        <p>To support you, follow attendance and progress during the internship, and keep an accurate record of the program.</p>
      </section>
      <section>
        <h3>Who sees it</h3>
        <p>Olentra’s internship admins and the staff they authorize; mentors see only the interns they mentor. Each time staff open or export it, that is recorded too.</p>
      </section>
      <section>
        <h3>How long it is kept</h3>
        <p>{retentionDays} days, then it is deleted automatically. You can see your own activity at any time on your Profile page.</p>
      </section>
    </div>
  );
}

/** Shown once, over the portal, until the intern acknowledges it. Nothing about them is stored before that. */
export default function ActivityNotice({ notice }) {
  const { commands } = useInternship();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function acknowledge() {
    setBusy(true);
    setError("");
    const result = await commands.acknowledgeActivityNotice();
    if (!result.ok) { setBusy(false); setError(result.error); return; }
    await notice.query.refresh();
    setBusy(false);
  }
  const block = event => event.preventDefault();
  return (
    <Dialog.Root open={notice.pending}>
      <Dialog.Portal>
        <Dialog.Overlay className={dashboardStyles.dialogOverlay} />
        <Dialog.Content className={`${dashboardStyles.dialogContent} ${styles.notice}`} onEscapeKeyDown={block} onPointerDownOutside={block} onInteractOutside={block}>
          <span className={styles.icon} aria-hidden="true"><ShieldCheck size={22} /></span>
          <Dialog.Title className={dashboardStyles.dialogTitle}>Your activity in this portal</Dialog.Title>
          <Dialog.Description className={dashboardStyles.dialogDescription}>
            Olentra records how the intern portal is used during your internship. Please read what that means before you continue.
          </Dialog.Description>
          <ActivityNoticeText retentionDays={notice.retentionDays} />
          {error && <p role="alert" className={styles.error}>{error}</p>}
          <div className={styles.actions}>
            <Button onClick={acknowledge} busy={busy} disabled={busy}>I understand, continue</Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
