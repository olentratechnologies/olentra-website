import { expect, test } from "bun:test";
import { APPLICATION_INVITE_SUBJECT, DEFAULT_INVITE_DAYS, INVITE_EXPIRY_DAYS, formatInviteExpiry, inviteExpiresAt, isInviteExpiryDays, renderApplicationInviteEmail } from "../../src/modules/email-templates/application-invite-email.mjs";
import { renderInternshipEmail } from "../../src/modules/email-templates/internship-email-layout.mjs";

const inviteUrl = "https://www.olentratechnologies.com/careers/intern?invite=abc_DEF-123";

test("the invite email carries the personal link, the recipient's name and the expiry in IST", () => {
  const html = renderApplicationInviteEmail({ name: "  Ira   <Invitee> ", inviteUrl, expiresAt: "2026-12-05T10:12:00.000Z", programName: "Software Engineer Intern" });
  expect(html).toContain("Hello Ira &lt;Invitee&gt;,");
  expect(html).not.toContain("<Invitee>");
  expect(html).toContain(`href="${inviteUrl}"`);
  expect(html).toContain("Apply Now");
  expect(html).toContain("Software Engineer Intern");
  expect(html).toContain(formatInviteExpiry("2026-12-05T10:12:00.000Z"));
  expect(formatInviteExpiry("2026-12-05T10:12:00.000Z")).toBe("Sat, 5 Dec 2026, 3:42 PM IST");
  expect(formatInviteExpiry("2026-12-05T20:05:00.000Z")).toBe("Sun, 6 Dec 2026, 1:35 AM IST");
});

test("the invite email uses the same branded layout as the other internship emails", () => {
  const html = renderApplicationInviteEmail({ name: "", inviteUrl, expiresAt: new Date() });
  const frame = renderInternshipEmail({ title: "x", content: "" });
  expect(html).toContain("Hello,");
  expect(html.slice(0, 200)).toBe(frame.slice(0, 200));
  expect(html).toContain("Olentra Technologies — Internship Invitation");
  expect(html).toContain("intern.support@olentratechnologies.com");
});

test("invite expiry choices and the subject stay within what the server accepts", () => {
  expect(INVITE_EXPIRY_DAYS).toEqual([3, 7, 14, 30]);
  expect(isInviteExpiryDays(DEFAULT_INVITE_DAYS)).toBe(true);
  for (const value of [0, 5, 31, "7", null]) expect(isInviteExpiryDays(value)).toBe(false);
  expect(inviteExpiresAt(3, new Date("2026-01-01T00:00:00Z")).toISOString()).toBe("2026-01-04T00:00:00.000Z");
  expect(APPLICATION_INVITE_SUBJECT.length).toBeLessThanOrEqual(160);
  expect(formatInviteExpiry("not a date")).toBe("");
});

test("an invite names its role, or the internship in general when it has none", async () => {
  const { applicationInviteSubject } = await import("../../src/modules/email-templates/application-invite-email.mjs");
  expect(applicationInviteSubject("Sales <Intern>")).toBe("You're invited to apply — Sales <Intern> | Olentra Technologies");
  expect(applicationInviteSubject("")).toBe("You're invited to apply — Internships at Olentra Technologies");
  const sales = renderApplicationInviteEmail({ name: "", inviteUrl, expiresAt: new Date(), programName: "Sales <Intern>" });
  expect(sales).toContain("<strong>Sales &lt;Intern&gt;</strong>");
  const general = renderApplicationInviteEmail({ name: "", inviteUrl, expiresAt: new Date() });
  expect(general).toContain("apply for an internship at");
  expect(general).not.toContain("Software Engineer");
});
