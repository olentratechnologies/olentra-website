/** The authorization identity shared by all internship transports and modules. */
export type Principal = {
  id: string;
  role: "company" | "intern";
  name: string;
  email: string;
  /** For an intern: the application this sign-in is working on (one person can apply to several roles). */
  applicationId: string | null;
  /** For an intern: every application on the account. */
  applicationIds?: string[];
  sessionVersion: number;
  staffRole?: string | null;
  permissions?: string[];
};

/** Side effects owned by the application composition root. */
export type ApplicantStatusNotice = {
  /** The application the notice is about (a person can have one per role). */
  applicationId?: string;
  to: string;
  name: string;
  programName: string;
  status: "instant-offer" | "direct-enrolled" | "offer-manual-reminder" | "offer-extended" | "offer-expired" | "offer-reminder" | "assessment-assigned" | "assessment-reminder" | "assessment-extended" | "assessment-received" | "public-assignment-sent" | "public-assignment-reminder" | "public-assignment-not-opened" | "public-assignment-halfway" | "public-assignment-last-hour" | "public-assignment-start-nudge" | "public-assignment-extended" | "public-assignment-second-chance" | "public-assignment-received" | "handbook-published" | "handbook-reminder" | "offer-revised" | "offer-revision-accepted" | "offer-revision-declined" | "offer-revision-withdrawn" | "shortlisted" | "selected" | "offer" | "offer-accepted" | "rejected" | "onboarding" | "onboarding-reminder" | "certificate" | "slack-invite" | "warning-first" | "warning-second" | "warning-final" | "internship-paused" | "internship-resumed";
  certificateNumber?: string;
  schedule?: Record<string, any>;
  /** The Day-1 assignment, for assessment-* emails. */
  assessment?: { title: string; dueAt: string; previousDueAt?: string; submitted?: boolean; videoUrl?: string; liveUrl?: string; repoUrl?: string; late?: boolean; handIn?: string; items?: { label: string; value: string }[]; hours?: number; mode?: "sent" | "start"; allowChanges?: boolean };
  /** A public assignment's personal link token, for public-assignment-* emails; the hook turns it into the link. */
  assignmentToken?: string;
  /** The intern handbook, for handbook-* emails. */
  handbook?: { title: string; version: string; updated?: boolean; changeNote?: string };
  pdfAttachment?: { filename: string; content: Buffer; contentType: string };
  /** The Slack invite link, for slack-invite emails. */
  slack?: { inviteUrl: string; expiresOn: string };
  /** What a warning, pause or resume email is about (warning-*, internship-* emails). */
  warning?: WarningEmailDetails;
};

export type WarningEmailDetails = { level: number; label: string; reasons: string[]; nextStep: string; note: string; cleared: boolean; supportEmail: string; inactiveDays: number };

export type InterviewScheduledNotice = {
  to: string;
  name: string;
  programName: string;
  scheduledAt: string;
  meetingUrl: string;
  interviewId?: string;
  sequence?: number;
  cancelReason?: string;
};

export type InternshipHooks = {
  sendMagicLink?: (to: string, name: string, applicationId: string) => Promise<unknown>;
  sendApplicationConfirmation?: (to: string, name: string, programName: string, applicationId: string, duration?: string) => Promise<unknown>;
  sendApplicantStatus?: (notice: ApplicantStatusNotice) => Promise<unknown>;
  sendInterviewScheduled?: (notice: InterviewScheduledNotice) => Promise<unknown>;
  sendInterviewReminder?: (notice: InterviewScheduledNotice) => Promise<unknown>;
  sendInterviewCancelled?: (notice: InterviewScheduledNotice) => Promise<unknown>;
  /** A plain reminder or digest email; `ctaPath` is a path on the website. */
  sendNotice?: (notice: { to: string; subject: string; intro: string; items: string[]; ctaLabel: string; ctaPath: string }) => Promise<unknown>;
  /** A selected custom email template addressed to exactly one recipient. */
  sendCustomEmail?: (notice: { to: string; subject: string; body: string; format: "html" | "text" }) => Promise<unknown>;
  /** A one-time portal sign-in link (15 minutes) for an admin opening a test account. */
  portalSignInLink?: (email: string, applicationId: string) => Promise<string>;
  /** A personal application invite; the hook turns `token` into the careers-page link. */
  sendApplicationInvite?: (notice: { to: string; name: string; token: string; expiresAt: string; programId?: string; programName?: string }) => Promise<unknown>;
};
