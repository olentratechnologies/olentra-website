import { CUSTOM_EMAIL_GREETING } from "../../../../backend/realtime-server/src/modules/templates/custom-email-greeting.mjs";
import { emailAction, emailParagraph, emailSignOff, renderInternshipEmail } from "../../../../backend/realtime-server/src/modules/email-templates/internship-email-layout.mjs";
import { APPLICATION_INVITE_SUBJECT } from "../../../../backend/realtime-server/src/modules/email-templates/application-invite-email.mjs";
export { normalizeCustomEmailName, renderCustomEmailGreeting } from "../../../../backend/realtime-server/src/modules/templates/custom-email-greeting.mjs";
export { renderInternshipTextEmail } from "../../../../backend/realtime-server/src/modules/email-templates/internship-email-layout.mjs";
import { formatInviteExpiry } from "../../../../backend/realtime-server/src/modules/email-templates/application-invite-email.mjs";
export { DEFAULT_INVITE_DAYS, INVITE_EXPIRY_DAYS, formatInviteExpiry, inviteExpiresAt, renderApplicationInviteEmail, applicationInviteSubject } from "../../../../backend/realtime-server/src/modules/email-templates/application-invite-email.mjs";

// Email content supplied by the user for the Custom email dashboard.
export const LINKEDIN_FOLLOWUP_TEMPLATE = Object.freeze({
  id: "linkedin-application-follow-up",
  name: "LinkedIn applicant follow-up",
  subject: "Thank you for applying — Software Engineer Intern | Olentra Technologies",
  format: "html",
  body: renderInternshipEmail({
    title: "Olentra Technologies — Internship Application",
    content: `
          ${emailParagraph(CUSTOM_EMAIL_GREETING)}
          ${emailParagraph("Thank you for your interest in the <strong>Software Engineer Intern</strong> opportunity at <strong>Olentra Technologies</strong> and for submitting your application through LinkedIn.")}
          <p style="margin:0 0 24px;font-size:16px;line-height:26px;">To help us review your profile, please complete your application through our official internship portal.</p>
          ${emailAction("Complete Your Application", "https://www.olentratechnologies.com/careers/intern")}
          ${emailParagraph("We appreciate your interest in joining our team and look forward to reviewing your application.")}
          ${emailSignOff("Recruitment Team")}
    `.trim(),
  }),
});

// Each recipient gets a personal, single-use application link. The server renders and sends it per
// recipient, so there is no shared body here; the dashboard previews it with a sample link.
export const APPLICATION_INVITE_TEMPLATE = Object.freeze({
  id: "application-invite",
  name: "Invite to apply (personal link)",
  subject: APPLICATION_INVITE_SUBJECT,
  format: "invite",
  body: "",
});

/** Built-in templates, listed before the team's saved text templates. All greet recipients by name. */
export const BUILT_IN_TEMPLATES = Object.freeze([LINKEDIN_FOLLOWUP_TEMPLATE, APPLICATION_INVITE_TEMPLATE]);

/** Shown in the dashboard preview instead of a real link. */
export const SAMPLE_INVITE_URL = "https://www.olentratechnologies.com/careers/intern?invite=your-personal-link";

/** The message an admin shares with a generated invite link (WhatsApp or the device share sheet). */
export function inviteShareMessage({ name, url, expiresAt }) {
  const first = String(name || "").trim().split(/\s+/)[0];
  const expiry = formatInviteExpiry(expiresAt);
  return `Hi${first ? ` ${first}` : ""}, you're invited to apply for the Software Engineer Intern program at Olentra Technologies.\n\nYour personal link (works once${expiry ? `, expires ${expiry}` : ""}):\n${url}`;
}

/** Opens WhatsApp with the invite message ready to send; the admin picks the chat. */
export function whatsappShareUrl(invite) {
  return `https://wa.me/?text=${encodeURIComponent(inviteShareMessage(invite))}`;
}
