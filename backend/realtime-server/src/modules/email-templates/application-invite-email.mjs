import { emailAction, emailPanel, emailParagraph, emailSignOff, escapeEmailHtml, renderInternshipEmail } from "./internship-email-layout.mjs";
import { normalizeCustomEmailName } from "../templates/custom-email-greeting.mjs";

// Shared by the realtime server (delivery) and the dashboard (preview), so it stays plain JavaScript.

/** The invite's subject: names the role when the invitation is for one, otherwise the internship in general. */
export function applicationInviteSubject(programName = "") {
  const role = String(programName || "").replace(/[\r\n]+/g, " ").trim();
  return role ? `You're invited to apply — ${role} | Olentra Technologies` : "You're invited to apply — Internships at Olentra Technologies";
}
/** The subject for an invitation to the original role (kept for older callers). */
export const APPLICATION_INVITE_SUBJECT = applicationInviteSubject("Software Engineer Intern");
/** How long an invite link may stay valid, in days. The admin picks one when sending. */
export const INVITE_EXPIRY_DAYS = Object.freeze([3, 7, 14, 30]);
export const DEFAULT_INVITE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export function isInviteExpiryDays(value) {
  return INVITE_EXPIRY_DAYS.includes(value);
}

/** When an invite sent at `from` stops working. */
export function inviteExpiresAt(days, from = new Date()) {
  return new Date(from.getTime() + days * DAY_MS);
}

const IST_PARTS = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true });

/**
 * "Sat, 5 Dec 2026, 3:42 PM IST": invite expiry in India time, the same zone the other emails use.
 * Built from parts so the punctuation is the same on every server and browser, whatever their locale data.
 */
export function formatInviteExpiry(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const part = Object.fromEntries(IST_PARTS.formatToParts(date).map(({ type, value: text }) => [type, text]));
  return `${part.weekday}, ${part.day} ${part.month} ${part.year}, ${part.hour}:${part.minute} ${String(part.dayPeriod || "").toUpperCase()} IST`;
}

/** The invitation email with one recipient's personal, single-use application link. */
export function renderApplicationInviteEmail({ name, inviteUrl, expiresAt, programName = "" }) {
  const recipient = escapeEmailHtml(normalizeCustomEmailName(name));
  const expiry = escapeEmailHtml(formatInviteExpiry(expiresAt));
  const role = String(programName || "").trim();
  return renderInternshipEmail({
    title: "Olentra Technologies — Internship Invitation",
    preheader: role ? `Your personal link to apply for the ${role} program.` : "Your personal link to apply for an internship at Olentra Technologies.",
    content: `
          ${emailParagraph(recipient ? `Hello ${recipient},` : "Hello,")}
          ${emailParagraph(role ? `You're invited to apply for the <strong>${escapeEmailHtml(role)}</strong> program at <strong>Olentra Technologies</strong>.` : "You're invited to apply for an internship at <strong>Olentra Technologies</strong>.")}
          <p style="margin:0 0 24px;font-size:16px;line-height:26px;">Use your personal link below to see the program details and submit your application.</p>
          ${emailAction("Apply Now", inviteUrl)}
          ${emailPanel(`<p style="margin:0;font-size:14px;line-height:22px;"><strong>Personal, single-use link.</strong> It works for one application from this email address${expiry ? ` and expires on <strong>${expiry}</strong>` : ""}.</p>`)}
          ${emailParagraph("If you weren't expecting this invitation, you can ignore this email.")}
          ${emailSignOff("Recruitment Team")}
    `.trim(),
  });
}
