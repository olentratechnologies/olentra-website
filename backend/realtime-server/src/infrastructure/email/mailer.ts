import { compensationLabel, istTimestamp, policyUrl } from "../../modules/programs/internship-policies.mjs";
import { scheduleDisplay, displayDate } from "../../modules/programs/schedule.mjs";
import { formatDeadline } from "../../modules/programs/offer-policy.mjs";
import { hoursLabel } from "../../modules/public-assignments/public-assignment-config.mjs";
import { emailDefinition, fillEmailTemplate, type AutomatedEmailId, type EmailTemplate } from "../../modules/email-templates/automated-templates";
import { interviewIcs, interviewTimeLabel, sessionTimeLabel } from "../../modules/interviews/ics";
import type { SigninEmailTemplateVariant } from "../../modules/email-templates/signin-template-settings";
import { emailAction, emailMessage, emailOfferHelp, emailPanel, emailParagraph, emailSignOff, escapeEmailHtml as escapeHtml, offerHelpText, renderInternshipEmail, renderInternshipTextEmail } from "../../modules/email-templates/internship-email-layout.mjs";

const POLICY_TERMS_EMAILS = new Set<string>(["offer", "instant-offer", "direct-enrolled", "offer-reminder", "offer-manual-reminder", "offer-extended", "offer-accepted", "offer-revised", "offer-revision-accepted", "offer-terms-confirmed"]);
/** Policy links go to the website these emails link to (INTERNSHIP_SITE_ORIGIN), so staging mail never points at production. */
const originOf = (url: string | undefined) => { try { return url ? new URL(url).origin : undefined; } catch { return undefined; } };

type SendResult = { ok: boolean; delivered: boolean; id?: string; error?: string };
type ApplicantStatus = "instant-offer" | "direct-enrolled" | "offer-terms-confirmed" | "offer-manual-reminder" | "offer-extended" | "offer-expired" | "offer-reminder" | "public-assignment-sent" | "public-assignment-reminder" | "public-assignment-not-opened" | "public-assignment-halfway" | "public-assignment-last-hour" | "public-assignment-start-nudge" | "public-assignment-extended" | "public-assignment-second-chance" | "public-assignment-received" | "handbook-published" | "handbook-reminder" | "offer-revised" | "offer-revision-accepted" | "offer-revision-declined" | "offer-revision-withdrawn" | "shortlisted" | "selected" | "offer" | "offer-accepted" | "rejected" | "onboarding" | "onboarding-reminder" | "certificate" | "slack-invite" | "warning-first" | "warning-second" | "warning-final" | "warning-upcoming" | "internship-paused" | "internship-resumed" | "project-assigned" | "batch-welcome" | "batch-welcome-moved";

interface ApplicantStatusEmailOptions {
  to: string;
  name: string;
  programName: string;
  status: ApplicantStatus;
  portalUrl: string;
  certificateVerifyUrl?: string;
  linkedinShareUrl?: string;
  schedule?: Record<string, any>;
  assessment?: { title: string; dueAt: string; previousDueAt?: string; submitted?: boolean; late?: boolean; handIn?: string; items?: { label: string; value: string }[]; hours?: number; mode?: "sent" | "start"; allowChanges?: boolean };
  handbook?: { title: string; version: string; updated?: boolean; changeNote?: string };
  pdfAttachment?: { filename: string; content: string | Buffer; contentType: string };
  slack?: { inviteUrl: string; expiresOn: string };
  warning?: { level: number; label: string; reasons: string[]; nextStep: string; note: string; cleared: boolean; supportEmail: string; inactiveDays: number; on?: string; todo?: string[] };
  project?: { id: string; name: string; startOn: string; dueOn: string; tasks: { title: string; dueOn: string }[] };
  welcome?: { batch: string; title: string; startsAt: string; minutes: number; meetingUrl: string; note: string; uid: string; sequence?: number; previousStartsAt?: string; test?: { to: string; name: string } };
}

interface InterviewScheduledEmailOptions {
  to: string;
  name: string;
  programName: string;
  scheduledAt: string;
  meetingUrl: string;
  portalUrl: string;
  /** For the calendar invite: the same id across reschedules, a higher sequence each time. */
  interviewId?: string;
  sequence?: number;
  /** Set when the interview was cancelled. */
  cancelReason?: string;
}

interface ApplicationEmailOptions {
  schedule?: Record<string, any>;
  to: string;
  name: string;
  programName: string;
  applicationId?: string;
  magicLinkUrl?: string;
}

interface MagicLinkEmailOptions {
  to: string;
  name?: string;
  magicLinkUrl: string;
  templateVariant?: SigninEmailTemplateVariant;
}

interface PasswordResetEmailOptions {
  to: string;
  name?: string;
  resetUrl: string;
}

const EMAIL_DELIVERY_TOKEN = process.env.EMAIL_DELIVERY_TOKEN;
const EMAIL_SERVER_URL = process.env.EMAIL_SERVER_URL || "http://127.0.0.1:3001";
const ACCOUNT_SECURITY_NOTICE = "Olentra will never request fee payments, banking credentials, or your account password via email.";

export function createInternshipMailer(deliveryToken = EMAIL_DELIVERY_TOKEN, deliveryUrl = EMAIL_SERVER_URL, resolveTemplate?: (id: AutomatedEmailId) => Promise<EmailTemplate>) {
  function resolveCandidateGreeting(rawName: string | undefined): { greeting: string; firstName: string; fullName: string } {
    const trimmed = String(rawName || "").trim();
    const lower = trimmed.toLowerCase();
    const isHandle =
      !trimmed ||
      lower === "there" ||
      lower === "unknown" ||
      lower === "applicant" ||
      lower === "candidate" ||
      (trimmed.includes("@") && !trimmed.includes("<")) ||
      (!trimmed.includes("<") && !trimmed.includes(">") && (!/\s/.test(trimmed) && /\d/.test(trimmed))) ||
      (!trimmed.includes("<") && !trimmed.includes(">") && (trimmed.match(/\d/g) || []).length >= (trimmed.match(/[a-zA-Z]/g) || []).length && /\d/.test(trimmed));

    if (isHandle) {
      return { greeting: "Hello,", firstName: "there", fullName: trimmed || "there" };
    }
    if (trimmed.includes("<") || trimmed.includes(">")) {
      return { greeting: `Hi ${trimmed},`, firstName: trimmed.split(/\s+/)[0] || trimmed, fullName: trimmed };
    }
    const cleanWord = (w: string) => (w.length ? w.charAt(0).toUpperCase() + w.slice(1) : w);
    const words = trimmed.split(/\s+/).filter(Boolean);
    const firstName = cleanWord(words[0] || "there");
    const fullName = words.map(cleanWord).join(" ");
    return { greeting: `Hi ${firstName},`, firstName, fullName };
  }


  type Attachment = { filename: string; content: string | Buffer; contentType: string };
  async function sendEmail(to: string, subject: string, html: string, text: string, attachments: Attachment[] = []): Promise<SendResult> {
    if (!deliveryToken) return { ok: false, delivered: false, error: "Central email delivery is not configured." };
    try {
      const response = await fetch(`${deliveryUrl.replace(/\/$/, "")}/api/email`, {
        method: "POST", headers: { Authorization: `Bearer ${deliveryToken}`, "Content-Type": "application/json" },
        signal: AbortSignal.timeout(45_000),
        body: JSON.stringify({ to: [to], subject, html, text, ...(attachments.length ? { attachments: attachments.map(file => ({ filename: file.filename, content: Buffer.from(file.content).toString("base64"), contentType: file.contentType })) } : {}) }),
      });
      if (!response.ok) { await response.body?.cancel().catch(() => {}); return { ok: false, delivered: false, error: `Central email delivery failed (${response.status}).` }; }
      const result = await response.json() as { success?: boolean; id?: string };
      if (!result.success || !result.id) return { ok: false, delivered: false, error: "Central email delivery was not acknowledged." };
      return { ok: true, delivered: true, id: result.id };
    } catch {
      return { ok: false, delivered: false, error: "Central email delivery is unavailable." };
    }
  }

  function plainTextFromHtml(html: string) {
    return html
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
      .replace(/<(br|\/p|\/div|\/tr|\/h[1-6]|\/li)\b[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&#(\d+);/g, (_match, value: string) => {
        const code = Number(value);
        return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
      })
      .replace(/&#x([\da-f]+);/gi, (_match, value: string) => {
        const code = Number.parseInt(value, 16);
        return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
      })
      .replace(/[ \t]+/g, " ")
      .replace(/ *\n */g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  /** "You have 24 hours, until …" or, when they start the clock themselves, when to start by. */
  function assignmentTiming(assignment: Record<string, any> | undefined) {
    if (!assignment) return "";
    const limit = hoursLabel(assignment.hours || 24), deadline = formatDeadline(assignment.dueAt);
    if (assignment.mode === "start") return `Start it whenever you’re ready before ${deadline || "the date on the assignment page"}. Once you press Start, you have ${limit} to hand in.`;
    return `You have ${limit}, until ${deadline || "the deadline shown on the assignment page"}.`;
  }
  /** "about 12 hours", "about 3 days", "less than an hour": what's left until a deadline, as the email goes. */
  function timeLeft(dueAt: string | undefined) {
    const ms = Date.parse(String(dueAt || "")) - Date.now();
    if (!Number.isFinite(ms)) return "some time";
    if (ms < 3_600_000) return "less than an hour";
    return `about ${hoursLabel(Math.round(ms / 3_600_000))}`;
  }
  /** "3 tasks", for the project-assigned email. */
  function projectTaskCount(project: { tasks?: unknown[]; wholeProject?: boolean } | undefined) {
    const count = Array.isArray(project?.tasks) ? project!.tasks!.length : 0;
    return count ? `${count} ${count === 1 ? "task" : "tasks"}` : project?.wholeProject ? "one submission: the finished project" : project ? "no tasks yet" : "its tasks";
  }
  function projectDay(value: unknown, otherwise: string) {
    const shown = displayDate(typeof value === "string" ? value : "");
    return !value || shown === "To be confirmed in your offer" ? otherwise : shown;
  }
  /** "Mon, 29 Jan", for task due dates. */
  function shortDay(value: unknown) {
    return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }) : "soon";
  }
  /** "Monday 28 December", for the day a warning is expected. Empty when there's no date. */
  function dayName(value: unknown) {
    return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).replace(",", "") : "";
  }
  const OFFER_HELP_EMAILS = new Set<string>(["offer", "instant-offer", "offer-manual-reminder", "offer-extended", "offer-reminder"]);
  const LEGACY_LATER_START = "Would you like to start on a later date? Email us at intern.support@olentratechnologies.com with the date you’d like to join, and we’ll let you know whether we can adjust your schedule. You can also write to us at the same address with any other questions about your offer.";
  function renderAutomated(id: AutomatedEmailId, options: Record<string, any>, template: EmailTemplate = emailDefinition(id)) {
    const definition = emailDefinition(id);
    const resolved = resolveCandidateGreeting(options.name);
    const time = options.scheduledAt ? interviewTimeLabel(options.scheduledAt) : "";
    let { subject, body } = fillEmailTemplate(template, {
      firstName: resolved.firstName,
      fullName: resolved.fullName,
      program: String(options.programName || ""),
      referenceId: String(options.applicationId || "pending"),
      interviewTime: time,
      decisionDeadline: formatDeadline(options.schedule?.expiresOn) || "the deadline shown in your candidate portal",
      previousDeadline: formatDeadline(options.schedule?.previousExpiresOn) || "your earlier deadline",
      assignmentTitle: String(options.assessment?.title || "Assignment"),
      assignmentHandIn: String(options.assessment?.handIn || "a video walkthrough, your live website and your public GitHub repository"),
      assignmentDeadline: formatDeadline(options.assessment?.dueAt) || "the deadline shown in your candidate portal",
      previousAssignmentDeadline: formatDeadline(options.assessment?.previousDueAt) || "your earlier deadline",
      assignmentHours: hoursLabel(options.assessment?.hours || 24),
      assignmentTiming: assignmentTiming(options.assessment),
      timeLeft: timeLeft(options.assessment?.dueAt),
      handbookTitle: String(options.handbook?.title || "Olentra Intern Handbook"),
      handbookVersion: String(options.handbook?.version || "1"),
      slackLinkExpiry: displayDate(options.slack?.expiresOn) === "To be confirmed in your offer" ? "the date shown in your candidate portal" : displayDate(options.slack?.expiresOn),
      supportEmail: String(options.warning?.supportEmail || "intern.support@olentratechnologies.com"),
      nextStep: String(options.warning?.nextStep || "a warning"),
      stepDate: dayName(options.warning?.on) || "the next working day",
      projectName: String(options.project?.name || "your new project"),
      taskCount: projectTaskCount(options.project),
      projectStart: projectDay(options.project?.startOn, "today"),
      projectDue: projectDay(options.project?.dueOn, "the due date in your portal"),
      batch: String(options.welcome?.batch || "your batch"),
      sessionTitle: String(options.welcome?.title || "our first session"),
      sessionTime: options.welcome?.startsAt ? sessionTimeLabel(options.welcome.startsAt) : "the time shown below",
      previousSessionTime: options.welcome?.previousStartsAt ? sessionTimeLabel(options.welcome.previousStartsAt) : "the earlier time",
      ...scheduleDisplay(options.schedule),
    });
    if (resolved.greeting === "Hello,") {
      body = body.replace(/^((?:Hi|Dear)\s+[^\n,]*,|Hello,)/, "Hello,");
    }
    // Offer emails show this help as its own box; drop the old paragraph from templates saved before it existed.
    const offerHelp = OFFER_HELP_EMAILS.has(id);
    if (offerHelp) body = body.split(LEGACY_LATER_START).join("").replace(/\n{3,}/g, "\n\n").trim();
    const details: string[] = [], buttons: { label: string; url: string }[] = [];
    const attachments: Attachment[] = [];
    if(id.startsWith("public-assignment-")&&options.assessment) {
      const assignment=options.assessment;
      if(id==="public-assignment-received")details.push(...(assignment.items||[]).map((item: { label: string; value: string })=>`${item.label}: ${item.value}`),...(assignment.late?["Handed in after the deadline."]:[]),...(assignment.allowChanges&&!assignment.late?["You can update your hand-in from the assignment page until the deadline."]:[]));
      else if(id==="public-assignment-second-chance")details.push(...(assignment.previousDueAt?[`Missed deadline: ${formatDeadline(assignment.previousDueAt)}`]:[]),`${assignment.mode==="start"?"Start by":"New deadline"}: ${formatDeadline(assignment.dueAt)}`,"This is a one-time extension. There won’t be another.");
      else if(id==="public-assignment-extended")details.push(...(assignment.previousDueAt?[`Previous deadline: ${formatDeadline(assignment.previousDueAt)}`]:[]),`${assignment.mode==="start"?"Start by":"New deadline"}: ${formatDeadline(assignment.dueAt)}`,...(assignment.submitted&&assignment.allowChanges?["You’ve already handed in. You can update your hand-in until the new deadline."]:[]));
      else if(assignment.mode==="start")details.push(`Start by: ${formatDeadline(assignment.dueAt)}`,`Time limit once you start: ${hoursLabel(assignment.hours||24)}`);
      else details.push(`Due: ${formatDeadline(assignment.dueAt)}`);
      if(id!=="public-assignment-received")details.push("This link is personal to you. Please don’t share it.");
    }
    if(id.startsWith("handbook-")&&options.handbook) {
      details.push(`Handbook: ${options.handbook.title} (version ${options.handbook.version})`);
      if(options.handbook.updated&&options.handbook.changeNote)details.push(`What changed: ${options.handbook.changeNote}`);
    }
    // Warnings, pauses and resumes list what happened and what comes next.
    if(id==="warning-upcoming" && options.warning) {
      const {todo=[],reasons,on}=options.warning;
      if(todo.length)details.push("What to do today:",...todo.map((line: string)=>`• ${line}`));
      if(reasons.length)details.push(`What the check on ${dayName(on)||"the next working day"} at 10:00 AM (India time) finds if nothing changes:`,...reasons.map((reason: string)=>`• ${reason}`));
    }
    else if((id.startsWith("warning-") || id.startsWith("internship-")) && options.warning) {
      const warning=options.warning;
      if(id.startsWith("warning-"))details.push(`${warning.label} (${warning.level} of 3)`);
      if(warning.reasons.length)details.push(...warning.reasons.map((reason: string)=>`• ${reason}`));
      else if(warning.note)details.push(id==="internship-resumed"?`Note from the team: ${warning.note}`:`Reason: ${warning.note}`);
      if(id.startsWith("warning-"))details.push(`What to do now: open your portal today, start or move your tasks forward, and post a daily update. Keep making progress at least every ${warning.inactiveDays} working ${warning.inactiveDays===1?"day":"days"}.`,warning.nextStep);
      if(id==="internship-paused")details.push("While your internship is suspended you can't start tasks, submit work or post updates, and your repository access is off.",`To discuss coming back, write to ${warning.supportEmail}.`);
      if(id==="internship-resumed")details.push(warning.cleared?"Your earlier warnings were cleared.":"Your earlier warnings still stand. Performance in your portal shows what comes next, and when.");
    }
    // A new project: its dates and every task with its due date.
    if(id==="project-assigned" && options.project) {
      const project=options.project;
      details.push(`Project: ${project.name}`,`Dates: ${projectDay(project.startOn,"today")} to ${projectDay(project.dueOn,"the due date in your portal")}`);
      if(project.tasks?.length)details.push("Tasks:",...project.tasks.map((task: { title: string; dueOn: string },position: number)=>`${position+1}. ${task.title} (due ${shortDay(task.dueOn)})`));
      else if(!project.wholeProject) details.push("Tasks: none yet. We'll email you when the first one is added.");
      if(project.wholeProject)details.push("How to submit: when the project is finished, open it in your portal and choose Submit project. You can send your repository, live site, documents or a file.");
    }
    // A batch's welcome: the session first, then their own start date. The Join button opens the meeting.
    if((id==="batch-welcome"||id==="batch-welcome-moved") && options.welcome) {
      const welcome=options.welcome;
      if(welcome.test)subject=`[Test] ${subject}`;
      // The session's details, once. The link itself is under the Join button.
      details.push(`Session: ${welcome.title}`,...(welcome.previousStartsAt?[`Previous time: ${sessionTimeLabel(welcome.previousStartsAt)}`]:[]),`${welcome.previousStartsAt?"New time":"Date and time"}: ${sessionTimeLabel(welcome.startsAt)}`,`Duration: ${welcome.minutes} minutes`);
      if(welcome.note)details.push(`Additional information: ${welcome.note}`);
      details.push(welcome.test?"This is a test email. Each participant receives their own personal joining link.":"This joining link is unique to you. Please do not share it.");
      buttons.push({ label: "Join the session", url: welcome.meetingUrl });
      attachments.push({ filename: "session.ics", contentType: "text/calendar; charset=utf-8; method=REQUEST", content: interviewIcs({ uid: `batch-welcome-${String(welcome.uid).replace(/[^A-Za-z0-9]+/g, "-")}`, sequence: Number(welcome.sequence || 0), startsAt: welcome.startsAt, minutes: welcome.minutes, summary: `Olentra · ${welcome.title}`, description: `${welcome.batch} · Join: ${welcome.meetingUrl}`, url: welcome.meetingUrl, method: "REQUEST" }) });
    }
    if(id !== "application-received" && id !== "rejected" && id !== "project-assigned" && id !== "batch-welcome" && id !== "batch-welcome-moved" && !id.startsWith("interview-") && !id.startsWith("public-assignment-") && !id.startsWith("handbook-") && !id.startsWith("warning-") && !id.startsWith("internship-") && id!=="signin") {
      const schedule=options.schedule;
      if(schedule?.startOn && schedule?.endOn) {
        if(schedule.historical)details.push("This message records an earlier offer version. Your current accepted terms are available in Certificates & Documents.");
        details.push(`Duration: ${schedule.durationLabel||scheduleDisplay(schedule).duration}`, `Start date: ${displayDate(schedule.startOn)}`, `Completion date: ${displayDate(schedule.endOn)}`, `Work arrangement: ${schedule.workMode||"Remote"}${schedule.schedule?` · ${schedule.schedule}`:""}`);
        if(id==="offer-extended"&&schedule.expiresOn)details.push(...(schedule.previousExpiresOn?[`Previous deadline: ${formatDeadline(schedule.previousExpiresOn)}`]:[]),`New deadline: ${formatDeadline(schedule.expiresOn)}`);
        if(["offer","instant-offer","offer-revised","offer-reminder"].includes(id)&&schedule.expiresOn) {
          if(id==="offer"&&schedule.extendedOn)details.push("Your decision deadline has been extended.");
          details.push(`Respond by: ${formatDeadline(schedule.expiresOn)}`,"Need more time? Write to intern.support@olentratechnologies.com before the deadline.");
        }
        if(schedule.reason)details.push(`Revision reason: ${schedule.reason}`);
      } else if(["application-received","shortlisted","selected"].includes(id)) details.push(`Duration: ${schedule?.durationLabel||"As described in the program"}`,"Start date to be confirmed in your offer.");
    }
    let customPanelHtml: string | null = null;

    if (id === "application-received") {
      const refId = String(options.applicationId || "pending");
      details.push(
        `Application reference: ${refId}`,
        "Review estimate: 3–5 business days. No portal account or action is required at this stage."
      );
      customPanelHtml = `
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="font-family:Arial,Helvetica,sans-serif;margin:2px 0;">
          <tr>
            <td style="font-family:Arial,Helvetica,sans-serif;padding:2px 0 12px;">
              <h2 style="margin:0 0 12px;font-size:18px;line-height:26px;color:#172033;">Application Details</h2>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="font-family:Arial,Helvetica,sans-serif;border-collapse:collapse;border:1px solid #dce4ee;">
                <tr>
                  <td width="38%" style="padding:10px 12px;border-bottom:1px solid #dce4ee;background:#f8fafc;font-size:13px;line-height:20px;font-weight:700;color:#334155;">Position</td>
                  <td style="padding:10px 12px;border-bottom:1px solid #dce4ee;font-size:13px;line-height:20px;color:#334155;">${escapeHtml(String(options.programName || ""))}</td>
                </tr>
                <tr>
                  <td style="padding:10px 12px;border-bottom:1px solid #dce4ee;background:#f8fafc;font-size:13px;line-height:20px;font-weight:700;color:#334155;">Application Reference</td>
                  <td style="padding:10px 12px;border-bottom:1px solid #dce4ee;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:13px;line-height:20px;font-weight:600;color:#0f172a;overflow-wrap:anywhere;word-break:break-all;">${escapeHtml(refId)}</td>
                </tr>
                <tr>
                  <td style="padding:10px 12px;border-bottom:1px solid #dce4ee;background:#f8fafc;font-size:13px;line-height:20px;font-weight:700;color:#334155;">Application Status</td>
                  <td style="padding:10px 12px;border-bottom:1px solid #dce4ee;font-size:13px;line-height:20px;color:#334155;">Received</td>
                </tr>
                <tr>
                  <td style="padding:10px 12px;background:#f8fafc;font-size:13px;line-height:20px;font-weight:700;color:#334155;">Expected Review Timeline</td>
                  <td style="padding:10px 12px;font-size:13px;line-height:20px;color:#334155;">3–5 business days</td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="font-family:Arial,Helvetica,sans-serif;padding:12px 0 18px;">
              <h2 style="margin:0 0 10px;font-size:18px;line-height:26px;color:#172033;">Internship Information</h2>
              <ul style="margin:0;padding:0 0 0 20px;font-size:14px;line-height:24px;color:#334155;">
                <li>Duration: ${escapeHtml(options.schedule?.durationLabel || "1 calendar month")}</li>
                <li>Start Date: To be confirmed in the official offer letter.</li>
              </ul>
            </td>
          </tr>
          <tr>
            <td style="font-family:Arial,Helvetica,sans-serif;padding:2px 0 4px;">
              <h2 style="margin:0 0 10px;font-size:18px;line-height:26px;color:#172033;">What Happens Next?</h2>
              <p style="margin:0 0 10px;font-size:15px;line-height:24px;color:#334155;">No portal registration or additional action is required from your side at this stage. Please keep an eye on your registered email address for further updates from our team.</p>
              <p style="margin:0;font-size:15px;line-height:24px;color:#334155;">Thank you for considering Olentra Technologies as part of your professional journey.</p>
            </td>
          </tr>
        </table>
      `.trim();
    }
    if (id.startsWith("interview-")) {
      details.push(`When: ${time}`);
      if (options.cancelReason) details.push(`Reason: ${options.cancelReason}`);
      if (id !== "interview-cancelled") buttons.push({ label: "Join your interview", url: options.meetingUrl });
      if (options.portalUrl) buttons.push({ label: "Open candidate portal", url: options.portalUrl });
      if (options.interviewId && id !== "interview-reminder") {
        const method = id === "interview-cancelled" ? "CANCEL" : "REQUEST";
        attachments.push({ filename: "interview.ics", contentType: `text/calendar; charset=utf-8; method=${method}`, content: interviewIcs({ uid: options.interviewId, sequence: options.sequence ?? 0, startsAt: options.scheduledAt, summary: `Olentra interview · ${options.programName}`, description: method === "CANCEL" ? "This interview was cancelled." : `Join: ${options.meetingUrl}`, url: options.meetingUrl, method }) });
      }
    }
    if (id === "selected" || id === "direct-enrolled") {
      buttons.push({ label: "Activate your internship portal", url: options.portalUrl });
      details.push("This button works once and expires in 24 hours. If it has expired, request a new sign-in link on the Olentra intern login page.");
    }
    // An instant offer reads like a formal offer; its button is a one-time sign-in link, since the candidate has no portal access yet.
    if (id === "instant-offer") {
      buttons.push({ label: "Open candidate portal", url: options.portalUrl });
      details.push("Single-use link · Expires in 24 hours. If it expires, request a new sign-in link.");
    }
    if (["offer", "offer-reminder", "offer-accepted", "offer-terms-confirmed", "onboarding", "certificate", "offer-revised", "offer-revision-accepted", "offer-revision-declined", "offer-revision-withdrawn"].includes(id)) buttons.push({ label: "Open candidate portal", url: options.portalUrl });
    if (id === "offer-manual-reminder") buttons.push({ label: "Review my offer", url: options.portalUrl });
    // One button only: straight to the offer.
    if (id === "offer-extended") buttons.push({ label: "Review & accept my offer", url: options.portalUrl });
    if (id.startsWith("public-assignment-") && id !== "public-assignment-received") buttons.push({ label: "Open the assignment", url: options.portalUrl });
    if (id === "onboarding-reminder") buttons.push({ label: "Complete my onboarding", url: options.portalUrl });
    if (id.startsWith("warning-") || id.startsWith("internship-")) buttons.push({ label: id === "warning-upcoming" ? "See my dates" : "Open my portal", url: options.portalUrl });
    if (id === "project-assigned") buttons.push({ label: "Open the project", url: options.portalUrl });
    if (id === "handbook-published" || id === "handbook-reminder") buttons.push({ label: "Read the handbook", url: options.portalUrl });
    // An outside link: the workspace’s Slack invitation (checked again just before sending).
    if (id === "slack-invite" && options.slack?.inviteUrl) buttons.push({ label: "Join Olentra on Slack", url: options.slack.inviteUrl });
    if (id === "offer-accepted" && options.linkedinShareUrl) {
      buttons.push({ label: "Share on LinkedIn (optional)", url: options.linkedinShareUrl });
    }
    if (["offer-accepted","offer-revision-accepted","direct-enrolled","offer-terms-confirmed"].includes(id) && options.pdfAttachment) {
      attachments.push(options.pdfAttachment);
    }
    if (id === "certificate") {
      if (options.certificateVerifyUrl) buttons.push({ label: "Verify your certificate", url: options.certificateVerifyUrl });
      if (options.linkedinShareUrl) buttons.push({ label: "Share your certificate on LinkedIn", url: options.linkedinShareUrl });
    }
    if (id === "signin") {
      buttons.push({ label: "Open candidate portal", url: options.magicLinkUrl });
      details.push("Single-use link · Expires in 24 hours", "This single-use link expires in 24 hours. If you didn’t request this link, you can safely ignore this email.");
    }
    if (id === "signin" || id === "selected" || id === "direct-enrolled") details.push(ACCOUNT_SECURITY_NOTICE);
    // Only emails that issue, remind about or record agreement to versioned terms. Expired, declined
    // and withdrawn offers don't restate terms the candidate never took up.
    if (POLICY_TERMS_EMAILS.has(id) && options.schedule?.policy) {
      const { policy } = options.schedule;
      details.push(
        `Issuer: ${policy.issuer}`,
        `Compensation: ${compensationLabel(options.schedule)}`,
        `${policy.profile === "extended" ? "Extended / Team Lead" : "Standard"} internship policies, version ${policy.version}. Review all five documents in your portal.`,
      );
      if (id === "direct-enrolled") details.push("Please confirm your agreement in the portal before completing onboarding.");
      const acceptedAt = options.schedule.policyAcceptance?.acceptedAt;
      if (id === "offer-terms-confirmed" && acceptedAt) details.push(`Confirmed in your portal on ${istTimestamp(acceptedAt)}. Your offer letter with these terms is attached.`);
      buttons.push({ label: "Exit and termination terms (v" + policy.version + ")", url: policyUrl("exit-and-termination", policy.version, originOf(options.portalUrl)) });
    }
    const panelContent = customPanelHtml || (details.length
      ? emailPanel(details.map(item => `<p style="margin:4px 0;font-size:14px;line-height:22px;overflow-wrap:break-word;word-wrap:break-word;">${escapeHtml(item)}</p>`).join(""))
      : "");
    const actions = buttons.filter(button => button.url);
    const signoffTeam = id === "application-received" ? "Talent Acquisition Team" : "The Olentra Team";
    const content = emailMessage(body)
      + panelContent
      + (offerHelp ? emailOfferHelp() : "")
      + actions.map(button => emailAction(button.label, button.url)).join("")
      + (template.body === definition.body ? emailSignOff(signoffTeam) : "");
    const html = renderInternshipEmail({ title: subject, preheader: body.slice(0, 180), content });
    const text = id === "application-received"
      ? [
          body,
          "Application Details",
          `Position: ${options.programName || ""}`,
          `Application Reference: ${String(options.applicationId || "pending")}`,
          "Application Status: Received",
          "Expected Review Timeline: 3–5 business days",
          "Internship Information",
          `- Duration: ${options.schedule?.durationLabel || "1 calendar month"}`,
          "- Start Date: To be confirmed in the official offer letter.",
          "What Happens Next?",
          "No portal registration or additional action is required from your side at this stage. Please keep an eye on your registered email address for further updates from our team.",
          "Thank you for considering Olentra Technologies as part of your professional journey.",
          `Best regards,\n${signoffTeam}\nOlentra Technologies`,
        ].join("\n\n")
      : [body, ...details, ...(offerHelp ? [offerHelpText()] : []), ...actions.map(button => `${button.label}: ${button.url}`), "The Olentra Team"].join("\n\n");
    return { subject, html, text, attachments };
  }
  async function automated(id: AutomatedEmailId, options: Record<string, any>) {
    const rendered = renderAutomated(id, options, await resolveTemplate?.(id));
    return sendEmail(options.to, rendered.subject, rendered.html, rendered.text, rendered.attachments);
  }

  return {
    renderAutomated,
    /** Sends a stored custom template to one recipient; bulk campaigns call this once per address. */
    async sendCustomEmail({ to, subject, body, format }: { to: string; subject: string; body: string; format: "html" | "text" }): Promise<SendResult> {
      const html = format === "html"
        ? body
        : renderInternshipTextEmail(subject, body);
      const text = format === "html" ? plainTextFromHtml(body) : body;
      return sendEmail(to, subject, html, text || body.replace(/<[^>]*>/g, " ").trim() || subject);
    },
    async sendInterviewScheduled(options: InterviewScheduledEmailOptions): Promise<SendResult> { return automated("interview-scheduled", options); },
    async sendInterviewCancelled(options: InterviewScheduledEmailOptions): Promise<SendResult> { return automated("interview-cancelled", options); },
    async sendInterviewReminder(options: InterviewScheduledEmailOptions): Promise<SendResult> { return automated("interview-reminder", options); },

    /** A reminder or digest with an intro, a short list and one button. */
    async sendNotice({ to, subject, intro, items, ctaLabel, ctaUrl, attachments = [] }: { to: string; subject: string; intro: string; items: string[]; ctaLabel: string; ctaUrl: string; attachments?: Attachment[] }): Promise<SendResult> {
      const text = `${intro}\n\n${items.map(item => `- ${item}`).join("\n")}\n\n${ctaLabel}: ${ctaUrl}\n\nThe Olentra Team`;
      const content = `
        ${emailMessage(intro)}
        ${emailPanel(`<ul style="margin:0;padding:0 0 0 19px;font-size:14px;line-height:22px;">${items.map(item => `<li style="padding:2px 0;">${escapeHtml(item)}</li>`).join("")}</ul>`)}
        ${emailAction(ctaLabel, ctaUrl)}
        ${emailSignOff("The Olentra Team")}
      `;
      const html = renderInternshipEmail({ title: subject, preheader: intro, content });
      return sendEmail(to, subject, html, text, attachments);
    },

    async sendApplicantStatus(options: ApplicantStatusEmailOptions): Promise<SendResult> { return automated(options.status, options); },
    async sendApplicationConfirmation(options: ApplicationEmailOptions): Promise<SendResult> { return automated("application-received", options); },
    async sendMagicLink(options: MagicLinkEmailOptions): Promise<SendResult> { return automated("signin", options); },

    async sendPasswordResetLink({ to, name = "there", resetUrl }: PasswordResetEmailOptions): Promise<SendResult> {
      const subject = "Reset your Olentra Internship Account Password";
      const text = `Hi ${name},\n\nWe received a request to reset the password for your Olentra Internship account.\n\nClick the link below to set a new password:\n\n${resetUrl}\n\nThis secure link is valid for 1 hour and can be used once.\n\nIf you did not request this password reset, you can safely ignore this email; your password will remain unchanged.\n\n${ACCOUNT_SECURITY_NOTICE}\n\nBest regards,\nThe Olentra Team`;

      const safeName = escapeHtml(String(name));
      const content = `
        ${emailParagraph(`Hi <strong>${safeName}</strong>,`)}
        ${emailParagraph("We received a request to reset the password for your Olentra Internship account. Click the button below to choose a new password:")}
        ${emailAction("Reset My Password", resetUrl)}
        ${emailPanel(`<p style="margin:0;font-size:14px;line-height:22px;"><strong>Security note:</strong> This single-use link is valid for 1 hour. If you did not request a password reset, you can safely ignore this email; your password will remain unchanged.</p><p style="margin:8px 0 0;font-size:14px;line-height:22px;">${ACCOUNT_SECURITY_NOTICE}</p>`)}
        ${emailSignOff("The Olentra Team")}
      `;
      const html = renderInternshipEmail({
        title: subject,
        preheader: "Reset your Olentra Internship account password. This secure link is valid for 1 hour.",
        content,
      });

      return sendEmail(to, subject, html, text);
    },
  };
}
