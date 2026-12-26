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
  staffRoleName?: string | null;
  permissions?: string[];
  /** Staff in a mentor role (the built-in Mentor, or a custom role marked as one) work only with the interns assigned to them. */
  mentoring?: boolean;
};

/** Side effects owned by the application composition root. */
export type ApplicantStatusNotice = {
  /** The application the notice is about (a person can have one per role). */
  applicationId?: string;
  to: string;
  name: string;
  programName: string;
  status: "instant-offer" | "direct-enrolled" | "offer-terms-confirmed" | "offer-manual-reminder" | "offer-extended" | "offer-expired" | "offer-reminder" | "public-assignment-sent" | "public-assignment-reminder" | "public-assignment-not-opened" | "public-assignment-halfway" | "public-assignment-last-hour" | "public-assignment-start-nudge" | "public-assignment-extended" | "public-assignment-second-chance" | "public-assignment-received" | "handbook-published" | "handbook-reminder" | "offer-revised" | "offer-revision-accepted" | "offer-revision-declined" | "offer-revision-withdrawn" | "shortlisted" | "selected" | "offer" | "offer-accepted" | "rejected" | "onboarding" | "onboarding-reminder" | "certificate" | "slack-invite" | "warning-first" | "warning-second" | "warning-final" | "warning-upcoming" | "internship-paused" | "internship-resumed" | "project-assigned" | "batch-welcome" | "batch-welcome-moved";
  certificateNumber?: string;
  schedule?: Record<string, any>;
  /** The assignment, for public-assignment-* emails (the name dates from the removed Day-1 assignment). */
  assessment?: { title: string; dueAt: string; previousDueAt?: string; submitted?: boolean; late?: boolean; handIn?: string; items?: { label: string; value: string }[]; hours?: number; mode?: "sent" | "start"; allowChanges?: boolean };
  /** A public assignment's personal link token, for public-assignment-* emails; the hook turns it into the link. */
  assignmentToken?: string;
  /** The intern handbook, for handbook-* emails. */
  handbook?: { title: string; version: string; updated?: boolean; changeNote?: string };
  pdfAttachment?: { filename: string; content: Buffer; contentType: string };
  /** The Slack invite link, for slack-invite emails. */
  slack?: { inviteUrl: string; expiresOn: string };
  /** What a warning, pause or resume email is about (warning-*, internship-* emails). */
  warning?: WarningEmailDetails;
  /** The library project, for project-assigned emails. */
  project?: ProjectEmailDetails;
  /** The batch's first session, for batch-welcome emails; `test` sends it to the admin who asked. */
  welcome?: WelcomeEmailDetails;
};

export type WelcomeEmailDetails = { batch: string; title: string; startsAt: string; minutes: number; meetingUrl: string; note: string; uid: string; sequence: number; previousStartsAt?: string; test?: { to: string; name: string } };

export type ProjectEmailDetails = { id: string; name: string; startOn: string; dueOn: string; tasks: { title: string; dueOn: string }[] };

export type WarningEmailDetails = { level: number; label: string; reasons: string[]; nextStep: string; note: string; cleared: boolean; supportEmail: string; inactiveDays: number; /** The day-before email: the date of the coming step, and what still helps. */ on?: string; todo?: string[] };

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
  sendNotice?: (notice: { to: string; subject: string; intro: string; items: string[]; ctaLabel: string; ctaPath: string; attachments?: { filename: string; content: string | Buffer; contentType: string }[] }) => Promise<unknown>;
  /** A selected custom email template addressed to exactly one recipient. */
  sendCustomEmail?: (notice: { to: string; subject: string; body: string; format: "html" | "text" }) => Promise<unknown>;
  /** A one-time portal sign-in link (15 minutes) for an admin opening a test account. */
  portalSignInLink?: (email: string, applicationId: string) => Promise<string>;
  /** Page path where an invited staff member sets their first password (one use, `seconds` long). */
  staffInvitePath?: (email: string, userId: string, version: number, seconds: number) => Promise<string>;
  /** A personal application invite; the hook turns `token` into the careers-page link. */
  sendApplicationInvite?: (notice: { to: string; name: string; token: string; expiresAt: string; programId?: string; programName?: string }) => Promise<unknown>;
};
