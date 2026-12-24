/**
 * The staff API's read table: every method a staff key may call, the params it may send with it,
 * what a Test-mode key may do with it, and what is taken out of the answer.
 *
 * This table is the only thing that keeps the staff API read-only and keeps a Test-mode key away
 * from real people. `execute` lets an admin through every permission check, and many writes need
 * no request key, so a method or a param that is not listed here must never reach the domain.
 *
 * Before adding or changing an entry, read the handler end to end (start at `execute` in
 * app/command-dispatcher.ts) and check four things: it writes nothing and calls no outside service
 * for the params listed; the param names, types and limits are the ones it really reads; how it
 * treats `testMode`; and the shape of what it returns. Then update
 * tests/unit/staff-read-table.test.ts, which pins this table on purpose.
 *
 * What is taken out of an answer follows the staff API's personal data rules. Account, file and image
 * ids, typed names and meeting details never leave (`drop`, beside the never-keys in redact.ts).
 * Phone, location and what staff wrote about a person leave only on a read about that one person,
 * and only when asked (`contact`, `notes`); on a list they are always removed. Profile links and a
 * person's own reasons belong to one-person reads, so a read that lists several people drops them.
 *
 * Several reads answer with stored documents as they are, so a field another module adds to such a
 * document leaves with it. When a module starts storing something on an application, an offer, an
 * intern, a task, a hand-in, a project or a certificate, decide here whether it may leave.
 *
 * Links to work stay whole: what a person handed in, and the project and task links interns can
 * see. The admin MCP server shows only their host unless the full address is asked for. A link
 * marked as not visible to interns is for staff only, and its address and note never leave.
 *
 * What Zoom or the AI service said when a call to it failed is not passed on: it can name a
 * meeting, an account or a person (see the value rules below). The email reads are the exception:
 * why a delivery failed is what they are for.
 *
 * File and line notes below are relative to src/ and were checked against the handlers.
 */

export type ParamSpec =
  | { type: "id" }                                    // ^[A-Za-z0-9_-]{1,120}$
  | { type: "text"; max: number }                     // free text such as a search; trimmed; at most max characters
  | { type: "enum"; values: readonly string[] }
  | { type: "int"; min: number; max: number }
  | { type: "bool" }
  | { type: "day" }                                   // YYYY-MM-DD
  | { type: "instant" }                               // ISO date-time
  | { type: "enumList"; values: readonly string[]; max: number };   // offer.list status only

export type RecordKind = "project" | "team" | "series" | "session" | "task" | "handIn";

/** What a Test-mode key may do with a method. */
export type TestRule =
  | { kind: "force" }                                  // the handler filters by mode: the API sets testMode: true
  | { kind: "content" }                                // shared content with no person data: allowed as it is
  | { kind: "refuse" }                                 // no real/test filter exists: never for test keys
  | { kind: "person"; param: string }                  // param must name an application with test: true
  | { kind: "record"; param: string; record: RecordKind }   // param names a record that must be test data
  | { kind: "verify" };                                // certificate.verify: only a test result may be returned

/**
 * A removal that depends on what a value says, for the few places where a path alone cannot tell
 * what must go. The path is written like the other paths.
 */
export type ValueRule =
  /** In each object the path leads to whose `where` field is one of `is`, the `remove` fields are taken out. */
  | { path: string; where: string; is: readonly (string | boolean)[]; remove: readonly string[] }
  /** Each text the path leads to that starts with `startsWith` becomes `becomes`. An empty `startsWith` means any text that is not empty. */
  | { path: string; startsWith: string; becomes: string };

export type ReadRule = {
  /** Every param the staff API accepts for this method. Anything else is refused for every key. */
  params: Readonly<Record<string, ParamSpec>>;
  required?: readonly string[];
  /** Rule for a Test-mode key. */
  test: TestRule;
  /** Extra checks for id params on a "force" method (for example applicationId on task.list). */
  testParams?: Readonly<Record<string, { kind: "person" } | { kind: "record"; record: RecordKind }>>;
  /** Dotted path of the row array, only on the seven unpaged list reads that accept `slice`. */
  rows?: string;
  /**
   * The param that names the one person, only on reads where `include` (contact, notes) is accepted.
   * On a list the param is optional, and `include` is accepted only together with it.
   */
  person?: string;
  /** Dotted paths removed from the result for every key. "*" stands for every item of an array. */
  drop?: readonly string[];
  /** Dotted paths removed unless the call has include "contact" / "notes". */
  contact?: readonly string[];
  notes?: readonly string[];
  /** Dotted paths removed for Test-mode keys only (real numbers inside shared content). */
  dropForTest?: readonly string[];
  /** Value rules applied for every key, after `drop`. */
  dropByValue?: readonly ValueRule[];
  /** Value rules applied unless the call has include "notes", after `notes`. */
  notesByValue?: readonly ValueRule[];
};

// ---- Param specs ---------------------------------------------------------------------------

const id: ParamSpec = { type: "id" };
const bool: ParamSpec = { type: "bool" };
const day: ParamSpec = { type: "day" };
const instant: ParamSpec = { type: "instant" };
const text = (max: number): ParamSpec => ({ type: "text", max });
const oneOf = (...values: string[]): ParamSpec => ({ type: "enum", values });

// The handlers clamp paging themselves, each a little differently (team.list stops at page 10,000,
// team.unassigned and the email log have no top). One range for all keeps a huge skip() out.
const page: ParamSpec = { type: "int", min: 1, max: 100_000 };
const pageSize: ParamSpec = { type: "int", min: 1, max: 100 };
// Batch names are free text chosen by admins; "all" or nothing means every batch.
const batch = text(120);
const schedule = oneOf("full_time", "part_time");
// A search is matched as plain text: every handler escapes it before using it as a pattern. Most
// cut it to 120 characters first and escape it afterwards.
const search = text(120);
// Two escape first and cut the escaped text to 120 (app/command-dispatcher.ts:698,
// modules/teams/teams.service.ts:39). A longer search can then end in half an escape, a pattern the
// database refuses, and the read fails as if the database were down. 60 characters are at most 120
// once escaped, so the cut never lands inside one.
const searchCutAfterEscaping = text(60);
const sortDirection = oneOf("asc", "desc");

// Statuses are matched as written in the database. A closed list turns a misspelt status into an
// error the caller can fix, where the handlers would quietly return nothing (or, for offers,
// everything). Each list is every value the portal produces; the lines are in modules/lifecycle/lifecycle.service.ts.
const APPLICATION_STATUSES = ["Applied", "Under Review", "Shortlisted", "Selected", "Joined", "Rejected", "Declined", "Withdrawn"];   // app/command-dispatcher.ts:1173; :580, :667
const OFFER_STATUSES = ["Open", "Accepted", "Declined", "Expired", "Withdrawn", "Superseded"];   // modules/lifecycle/offer-list.ts:12
const INTERN_STATUSES = ["Active", "Paused", "Completed", "Dropped"];                              // :1162
const TASK_STATUSES = ["Todo", "In progress", "Under review", "Changes requested", "Approved"];   // :1025, :1133, :1144, :1153-1156
const SUBMISSION_STATUSES = ["Submitted", "Approved", "Changes requested", "Replaced"];           // :1138, :1142, :1153-1154
const PROJECT_STATUSES = ["Planning", "In progress", "In review", "Completed"];                   // :979
// The portal only ever writes "Issued" (:1195); the dashboard also understands "Revoked" on older rows.
const CERTIFICATE_STATUSES = ["Issued", "Revoked"];

// ---- Test-mode rules -----------------------------------------------------------------------

const FORCE: TestRule = { kind: "force" };
const CONTENT: TestRule = { kind: "content" };
const REFUSE: TestRule = { kind: "refuse" };
const VERIFY: TestRule = { kind: "verify" };
const person = (param: string): TestRule => ({ kind: "person", param });
const record = (param: string, kind: RecordKind): TestRule => ({ kind: "record", param, record: kind });

// ---- Result paths --------------------------------------------------------------------------

/** The same field names under one place in a result: under("items.*", "phone") gives "items.*.phone". */
const under = (place: string, ...names: string[]) => names.map(name => `${place}.${name}`);

// Staff get an application as the stored document (app/command-dispatcher.ts:139-143), so what must
// go from it is named here once, for the list and for the single read.
const APPLICATION = {
  // Staff account ids under other names. The names beside them (assignedToName, bookmarkedByName) stay.
  accountIds: ["assignedTo", "bookmarkedBy", "testSubmittedBy"],
  // The person's place in the Slack workspace, kept on the application by the Slack sync
  // (modules/slack/slack-access.ts:315, :594, :612, :787): their Slack member id, the email and name
  // they use there, and what the portal sent them. Slack is not part of version 1.
  slack: ["slackAccount", "slackUnlinked", "slackAccountPrevious"],
  contact: ["phone", "location"],
  // Today's code writes only `notes`; `internalNotes` is listed in case older rows carry it.
  notes: ["notes", "internalNotes"],
  // Profile links and the person's own reason for withdrawing are for one-person reads only.
  onePersonOnly: ["linkedin", "linkedinKey", "github", "githubAccount", "videoUrl", "withdrawalReason"],
};

// What is left of a policy receipt (modules/lifecycle/offer-agreement.ts:70-76) is its date and
// versions: acceptedAt, version, policyVersion. typedName, ip, userAgent and actorId are never-keys
// already; these are the rest.
const RECEIPT = ["applicationId", "offerId", "method", "policyIds", "digest", "acknowledgement"];

// Onboarding documents are a map keyed by checklist id, not a list. Their file id is `attachmentId`,
// a never-key, so it goes at any depth; these paths say so again for an engine that walks maps with "*".
const ONBOARDING_FILES = "documents.*.attachmentId";
// What the reviewer wrote when asking for a document again (modules/lifecycle/lifecycle.service.ts:637-639).
const ONBOARDING_REVIEW_NOTES = "documents.*.note";

// ---- Value rules ---------------------------------------------------------------------------

// The portal writes an application's timeline itself, but a few entries carry what a staff member
// typed: how an in-person enrolment was agreed (modules/lifecycle/offer-schedules.ts:64, the same
// text as the offer's agreementNote), the reason beside an offer or a schedule revision (:130), why
// a revision was withdrawn (:142) and why an interview was cancelled
// (modules/lifecycle/lifecycle.service.ts:1243). Their `detail` is a staff note. Title and date
// stay, and so does every other entry: "Interview scheduled for <time>." is how interview times are read.
const TIMELINE_NOTES = ["Internship offer accepted in person", "Offer sent", "Instant offer sent", "Offer schedule revision proposed", "Offer revision withdrawn", "Interview cancelled"];
const timelineNotes = (entries: string): ValueRule => ({ path: entries, where: "title", is: TIMELINE_NOTES, remove: ["detail"] });

// When the name or email on a resume differs from the application's, the review says so in two
// sentences that quote both (modules/ai-review/review.ts:168, :170). The resume is then usually
// someone else's, so each sentence is kept without the name and the address.
const resumeIdentity = (concerns: string): ValueRule[] => [
  { path: concerns, startsWith: "The name on the resume (", becomes: "The name on the resume doesn't match the applicant. Check the right file was uploaded." },
  { path: concerns, startsWith: "The resume email (", becomes: "The resume email differs from the application email." },
];

// A review that broke gives as its reason "The AI review failed: " and whatever the AI service or
// the code said (modules/ai-review/ai-review.service.ts:144, assignment-failures.ts:5). That text
// can name the vendor account, or repeat what the model wrote about the person.
const aiFailure = (reason: string): ValueRule => ({ path: reason, startsWith: "The AI review failed: ", becomes: "The AI review failed." });

// What Zoom answered when a call to it failed is stored word for word
// (modules/zoom/zoom-client.ts:74-78) and can name a meeting id or the host's email, which never
// leave. Where such a text is the only sign that something failed, it becomes a sentence that still
// says so. A progress note beside a status is simply dropped.
const zoomFailure = (error: string): ValueRule => ({ path: error, startsWith: "", becomes: "This step failed. The dashboard shows what went wrong." });

// A link interns cannot see is for staff only (modules/lifecycle/link-input.ts:23): its address
// and its note never leave. Project and task links are saved the same way.
const staffOnlyLinks = (links: string): ValueRule => ({ path: links, where: "visibleToInterns", is: [false], remove: ["url", "note"] });

// ---- The table -----------------------------------------------------------------------------

/**
 * Freezes a rule and gives its lookups no inherited names, so "constructor" or "__proto__" can
 * never pass as a listed param, whichever way a caller checks.
 */
function read(rule: ReadRule): ReadRule {
  const bare = <T extends object>(entries: Readonly<Record<string, T>>) => {
    const copy = Object.create(null) as Record<string, T>;
    for (const [name, value] of Object.entries(entries)) copy[name] = Object.freeze({ ...value, ...("values" in value ? { values: Object.freeze([...(value.values as string[])]) } : {}) });
    return Object.freeze(copy);
  };
  const list = (paths: readonly string[] | undefined) => (paths ? Object.freeze([...paths]) : undefined);
  const byValue = (found: readonly ValueRule[] | undefined) => (found ? Object.freeze(found.map(item => Object.freeze("where" in item ? { ...item, is: Object.freeze([...item.is]), remove: Object.freeze([...item.remove]) } : { ...item }))) : undefined);
  return Object.freeze({
    params: bare(rule.params),
    ...(rule.required ? { required: list(rule.required) } : {}),
    test: Object.freeze({ ...rule.test }),
    ...(rule.testParams ? { testParams: bare(rule.testParams) } : {}),
    ...(rule.rows !== undefined ? { rows: rule.rows } : {}),
    ...(rule.person !== undefined ? { person: rule.person } : {}),
    ...(rule.drop ? { drop: list(rule.drop) } : {}),
    ...(rule.contact ? { contact: list(rule.contact) } : {}),
    ...(rule.notes ? { notes: list(rule.notes) } : {}),
    ...(rule.dropForTest ? { dropForTest: list(rule.dropForTest) } : {}),
    ...(rule.dropByValue ? { dropByValue: byValue(rule.dropByValue) } : {}),
    ...(rule.notesByValue ? { notesByValue: byValue(rule.notesByValue) } : {}),
  }) as ReadRule;
}

/** The method lookup has no inherited names either: "toString" is not a read method. */
const table = (entries: Record<string, ReadRule>): Readonly<Record<string, ReadRule>> => Object.freeze(Object.assign(Object.create(null) as Record<string, ReadRule>, entries));

/** The 53 read methods of version 1. Everything else, every write included, is refused. */
export const STAFF_API_READS: Readonly<Record<string, ReadRule>> = table({

  // ---- Roles, batches and overall numbers ----
  // app/command-dispatcher.ts:656-660 → modules/programs/batches.ts:68-89. Reads only testMode.
  "program.batches": read({ params: {}, test: FORCE }),

  // modules/programs/programs.service.ts:276-282. Roles are shared content, but the applicant and
  // intern counts beside them always leave test accounts out (:223-234), so they are real numbers.
  "program.list": read({
    params: {},
    test: CONTENT,
    dropForTest: ["items.*.applications", "items.*.interns"],
  }),

  // modules/programs/programs.service.ts:283 → :211-222. `media` holds signed links to unpublished
  // images, good for up to two hours (modules/media/media.service.ts:113-120). The ids of those
  // images also sit in the draft and published text (coverImageId is a never-key already).
  // The same two real counts as program.list are in this answer.
  "program.get": read({
    params: { id },
    required: ["id"],
    test: CONTENT,
    drop: ["media", "draft.seo.ogImageId", "draft.gallery.*.mediaId", "published.seo.ogImageId", "published.gallery.*.mediaId"],
    dropForTest: ["applications", "interns"],
  }),

  // app/command-dispatcher.ts:661-665 → modules/communications/communications.service.ts:231-256. Counts only.
  "insights.staff": read({ params: { batch, schedule }, test: FORCE }),

  // app/command-dispatcher.ts:651 → :320-325. Published roles and public settings; reads no param.
  "intern.public": read({ params: {}, test: CONTENT }),

  // ---- Applications ----
  // app/command-dispatcher.ts:666-736. The filter always starts with the real/test scope (:670) and
  // no param takes it off. AI scores can be decimals; whole numbers are enough to filter by.
  "application.list": read({
    params: {
      page, pageSize,
      status: oneOf(...APPLICATION_STATUSES), programId: id, schedule, batch,
      video: oneOf("with", "without"), assignee: oneOf("me", "unassigned"), bookmarked: bool,
      aiRecommendation: oneOf("Strongly recommended", "Recommended", "Maybe", "Not recommended", "Needs manual review", "pending"),
      aiReviewStatus: oneOf("unreviewed", "pending", "done", "manual"), aiResume: oneOf("with", "without"),
      aiScoreMin: { type: "int", min: 0, max: 10 }, aiScoreMax: { type: "int", min: 0, max: 10 },
      aiReviewedFrom: day, aiReviewedTo: day, dateFrom: day, dateTo: day,
      search: searchCutAfterEscaping, query: searchCutAfterEscaping, skill: text(80), withoutOffer: bool,
      assignment: oneOf("handed_in", "to_review", "Qualified", "Not qualified", "On hold"),
      sortField: oneOf("name", "program", "college", "appliedOn", "status", "score", "aiScore"), sortDirection,
      videosFirst: bool, facets: bool,
    },
    test: FORCE,
    drop: under("items.*", ...APPLICATION.accountIds, ...APPLICATION.slack, ...APPLICATION.onePersonOnly),
    contact: under("items.*", ...APPLICATION.contact),
    notes: under("items.*", ...APPLICATION.notes),
    notesByValue: [timelineNotes("items.*.history.*")],
  }),

  // app/command-dispatcher.ts:737-747. Any id opens, in either mode. The GitHub login is a profile
  // link and stays on this one-person read; the number beside it is the person's GitHub account id
  // (modules/github/github-access.ts:188, :261).
  "application.get": read({
    params: { id },
    required: ["id"],
    test: person("id"),
    person: "id",
    drop: [...APPLICATION.accountIds, ...APPLICATION.slack, "githubAccount.id"],
    contact: APPLICATION.contact,
    notes: APPLICATION.notes,
    notesByValue: [timelineNotes("history.*")],
  }),

  // app/command-dispatcher.ts:1127-1133 → modules/email-log/email-log.ts:257-260. The rows carry no
  // application id, so for a test key only the check before the read protects them.
  "application.emails": read({ params: { applicationId: id }, required: ["applicationId"], test: person("applicationId") }),

  // app/command-dispatcher.ts:1258-1261 → modules/queries/query.service.ts:39-48. The stored offer,
  // onboarding and intern documents, as they are (three nulls for anyone but an admin).
  // agreementNote is what staff wrote about an in-person enrolment (modules/lifecycle/offer-schedules.ts:51).
  "application.workflow": read({
    params: { applicationId: id },
    required: ["applicationId"],
    test: person("applicationId"),
    person: "applicationId",
    drop: [
      "offer.createdBy", "offer.acceptedBy", "offer.pendingRevision.createdBy", "offer.pendingRevision.acceptedBy",
      ...under("offer.policyAcceptance", ...RECEIPT), ...under("offer.pendingRevision.policyAcceptance", ...RECEIPT),
      `onboarding.${ONBOARDING_FILES}`,
      "intern.mentorId", "intern.standing.pausedBy.id",
    ],
    contact: ["onboarding.phone", "onboarding.location"],
    notes: ["offer.agreementNote", `onboarding.${ONBOARDING_REVIEW_NOTES}`, "intern.standing.pausedReason", "intern.standing.excusedReason"],
  }),

  // app/command-dispatcher.ts:634 → modules/files/resume-access.ts:48-79. File name, type and size;
  // no bytes and no storage call. `resume.id` is the file id (:70).
  "application.resume": read({
    params: { applicationId: id },
    required: ["applicationId"],
    test: person("applicationId"),
    drop: ["resume.id"],
  }),

  // modules/ai-review/ai-review.service.ts:207-221. Reads the one queue row; never starts a review.
  // `candidate` is the name, email, phone and location the AI read off the resume
  // (modules/ai-review/review.ts:146): never sent, as in modules/queries/skill-profile.ts:22-46.
  // `links` are also read off the resume and can hold a phone or mail link, so they count as contact.
  // The same name and email come back inside two of the concerns (review.ts:197).
  "application.aiReview": read({
    params: { applicationId: id },
    required: ["applicationId"],
    test: person("applicationId"),
    person: "applicationId",
    drop: ["outcome.result.candidate"],
    dropByValue: [...resumeIdentity("outcome.result.concerns.*"), aiFailure("outcome.reason")],
    contact: ["outcome.result.links"],
  }),

  // app/command-dispatcher.ts:636 → modules/applications/rejections.ts:55-85. Up to 10,000 rows, no paging.
  "application.unprocessed": read({ params: { schedule, batch }, test: FORCE, rows: "items" }),

  // modules/reviews/reviews.service.ts:77-85. reviewerId is a staff account id (:71); reviewerName stays.
  "review.list": read({
    params: { applicationId: id },
    required: ["applicationId"],
    test: person("applicationId"),
    person: "applicationId",
    drop: ["reviews.*.reviewerId", "mine.reviewerId"],
    notes: ["reviews.*.comment", "mine.comment"],
  }),

  // ---- Email log ----
  // app/command-dispatcher.ts:1091-1095 → modules/email-log/email-log.ts:191-227. Every email the
  // system sent, staff invites and password resets included, with no real/test filter at all.
  "email.log": read({
    params: { status: oneOf("sent", "failed"), kind: text(80), q: text(120), from: instant, to: instant, page, pageSize },
    test: REFUSE,
  }),

  // app/command-dispatcher.ts:652-655 → modules/outbox/email-progress.ts:51-90. Counts over the whole
  // queue, and for admins up to three error texts that can name a recipient.
  "email.progress": read({ params: { since: instant }, test: REFUSE }),

  // ---- Offers and onboarding ----
  // modules/lifecycle/lifecycle.service.ts:392 → modules/lifecycle/offer-list.ts:171-226. The handler
  // takes one status or a list, and ignores a status it doesn't know (which would list everything);
  // here it is always a list of known ones. createdBy is a staff account id (offer-list.ts:106).
  "offer.list": read({
    params: {
      search, status: { type: "enumList", values: OFFER_STATUSES, max: OFFER_STATUSES.length },
      type: oneOf("formal", "instant", "direct"), agreement: oneOf("confirmation-due", "revision-pending"), currentOnly: bool,
      schedule, batch, sort: oneOf("newest", "oldest", "name", "start"), page, pageSize,
    },
    test: FORCE,
    drop: ["items.*.createdBy", ...under("items.*.policyAcceptance", ...RECEIPT)],
  }),

  // modules/lifecycle/lifecycle.service.ts:462 → modules/lifecycle/offer-schedules.ts:22-28. The answer
  // is a list of stored version documents, so its paths start with "*". createdBy and acceptedBy are
  // staff account ids (offer-schedules.ts:59, :120); acceptedByName stays.
  "offer.versions": read({
    params: { applicationId: id },
    required: ["applicationId"],
    test: person("applicationId"),
    person: "applicationId",
    drop: ["*.createdBy", "*.acceptedBy", ...under("*.policyAcceptance", ...RECEIPT)],
    notes: ["*.agreementNote"],
  }),

  // modules/lifecycle/lifecycle.service.ts:457-461 → :211-244; days is checked at :48-52. No paging.
  "offer.extendable": read({ params: { days: { type: "int", min: 1, max: 30 }, schedule, batch }, test: FORCE, rows: "items" }),

  // modules/lifecycle/lifecycle.service.ts:452-456 → :249-274. No paging.
  "offer.expiredNotices": read({ params: { schedule, batch }, test: FORCE, rows: "items" }),

  // modules/lifecycle/lifecycle.service.ts:447-451 → :175-202. No paging.
  "onboarding.pending": read({ params: { schedule, batch }, test: FORCE, rows: "items" }),

  // modules/lifecycle/lifecycle.service.ts:393-397 → :280-322. No paging. Each row carries the form's
  // phone and location (:317) and its documents, with what the reviewer wrote about each.
  "onboarding.reviewQueue": read({
    params: { schedule, batch },
    test: FORCE,
    rows: "items",
    drop: [`items.*.${ONBOARDING_FILES}`],
    contact: ["items.*.details.phone", "items.*.details.location"],
    notes: [`items.*.${ONBOARDING_REVIEW_NOTES}`],
  }),

  // ---- Handbooks ----
  // modules/handbooks/handbooks.ts:368-386. The audience and acknowledged counts follow the mode.
  "handbook.list": read({ params: { schedule, batch, includeTemplate: bool }, test: FORCE }),

  // modules/handbooks/handbooks.ts:387-405. Text and version history. The acknowledgement count per
  // version covers everyone, real and test (:391).
  "handbook.get": read({
    params: { id, version: { type: "int", min: 1, max: 100_000 } },
    required: ["id"],
    test: CONTENT,
    dropForTest: ["versions.*.acknowledgements"],
  }),

  // modules/handbooks/handbooks.ts:504-517 → :232-257. No paging. `id` picks the handbook, not a
  // person. acknowledgement.name is the name the intern typed to sign (:254).
  "handbook.tracking": read({
    params: { id, schedule, batch },
    required: ["id"],
    test: FORCE,
    rows: "items",
    drop: ["items.*.acknowledgement.name"],
  }),

  // ---- Public assignments ----
  // modules/public-assignments/public-assignments.ts:362-363, :375-394; row shape :194-211. Up to
  // 20,000 rows, no paging. sentBy and review.reviewerId are staff account ids (:94, :424).
  // The applicant's profile links ride on every row and are for one-person reads only.
  "publicAssignment.submissions": read({
    params: { assignmentId: id, batch, schedule },
    test: FORCE,
    rows: "items",
    drop: ["items.*.sentBy", "items.*.review.reviewerId", "items.*.github", "items.*.linkedin", "items.*.videoUrl"],
    notes: ["items.*.review.notes"],
  }),

  // modules/public-assignments/public-assignments.ts:364-374. One applicant's hand-ins, in either mode.
  "publicAssignment.forApplication": read({
    params: { applicationId: id },
    required: ["applicationId"],
    test: person("applicationId"),
    person: "applicationId",
    drop: ["items.*.sentBy", "items.*.review.reviewerId"],
    notes: ["items.*.review.notes"],
  }),

  // modules/ai-review/assignment-ai.service.ts:168-183. `id` is the hand-in (PAS-…), not the
  // application. Reads one queue row; never starts scoring. When most files match another hand-in,
  // the answer names that other applicant twice (:67-74): in copyOf, and in the first of
  // result.concerns. A path can't take one sentence out of a list, so the concerns go as a whole;
  // copyOf.percent stays. While a hand-in waits for another try, `error` is what the last try's
  // failure said, word for word (:137, :179), and a review that gave up keeps the same text as its
  // reason, twice (:94, :134).
  "publicAssignment.aiReview": read({
    params: { id },
    required: ["id"],
    test: record("id", "handIn"),
    drop: ["error", "outcome.copyOf.applicationId", "outcome.copyOf.name", "outcome.result.concerns"],
    dropByValue: [aiFailure("outcome.reason"), aiFailure("outcome.facts.repo.reason")],
  }),

  // modules/public-assignments/public-assignments.ts:470-485. Definitions are shared content; the
  // sent and handed-in counts follow the mode.
  "publicAssignment.list": read({ params: { batch, schedule }, test: FORCE }),

  // ---- Learning links and message templates ----
  // modules/resources/resources.service.ts:60 → :35-36. A plain list of links.
  "resource.list": read({ params: {}, test: CONTENT }),

  // modules/templates/templates.service.ts:78-81. A plain list of up to 50 templates.
  "template.list": read({ params: {}, test: CONTENT }),

  // ---- Certificates ----
  // modules/queries/query.service.ts:161-169. The real/test filter is always on (:163).
  // issuedBy and revokedBy are not in today's code; listed in case older rows carry an account id.
  "certificate.list": read({
    params: {
      page, pageSize, batch, schedule, search, query: search, programId: id, status: oneOf(...CERTIFICATE_STATUSES),
      sortField: oneOf("recipient", "program", "issuedOn", "status", "certificateNumber"), sortDirection,
    },
    test: FORCE,
    drop: ["items.*.issuedBy", "items.*.revokedBy"],
  }),

  // app/command-dispatcher.ts:1286-1295. A real number answers with the real recipient's name; a test
  // certificate answers valid: false with test: true.
  "certificate.verify": read({ params: { number: id }, required: ["number"], test: VERIFY }),

  // ---- Interns and their work ----
  // modules/queries/query.service.ts:97-116. The real/test filter is always on (:99). Rows are the
  // stored intern documents: mentorId is a staff account id, and standing.pausedBy holds one beside
  // the name (modules/warnings/warnings.service.ts:143, :168). Profile links come with the
  // interns.profiles permission (query.service.ts:17, :106) and are for one-person reads only.
  "intern.list": read({
    params: {
      page, pageSize, batch, schedule, eligible: bool, search, query: search, programId: id, status: oneOf(...INTERN_STATUSES),
      sortField: oneOf("name", "email", "program", "batch", "project", "status", "joinedOn", "aiScore"), sortDirection,
    },
    test: FORCE,
    drop: ["items.*.mentorId", "items.*.standing.pausedBy.id", ...under("items.*.application", "linkedin", "github", "videoUrl")],
    notes: ["items.*.standing.pausedReason", "items.*.standing.excusedReason"],
  }),

  // modules/queries/query.service.ts:136-149, :206-211. `id` and `taskId` are never accepted: they
  // filter nothing here, yet either one switches the real/test filter off for the whole list (:95, :138).
  // projectId alone keeps the filter. A task's links are saved the way a project's are
  // (modules/lifecycle/lifecycle.service.ts:96-100).
  "task.list": read({
    params: {
      page, pageSize, projectId: id, applicationId: id, kind: oneOf("project", "task", "work"), search, query: search, programId: id,
      status: oneOf(...TASK_STATUSES), sortField: oneOf("title", "status", "dueOn", "createdOn", "submittedOn", "name"), sortDirection,
    },
    test: FORCE,
    testParams: { applicationId: { kind: "person" } },
    dropByValue: [staffOnlyLinks("items.*.links.*")],
  }),

  // modules/queries/query.service.ts:150-160. `id` is never accepted: it filters nothing and switches
  // the real/test filter off (:95, :152). taskId and applicationId do filter, and also switch it off.
  // `feedback` is what the reviewer wrote about a hand-in (modules/lifecycle/lifecycle.service.ts:1153-1154).
  // It leaves only when the list is narrowed to one person with applicationId and the call asks for notes.
  "submission.list": read({
    params: {
      page, pageSize, taskId: id, applicationId: id, projectId: id, search, query: search, programId: id,
      status: oneOf(...SUBMISSION_STATUSES), sortField: oneOf("submittedOn", "reviewedOn", "status", "version", "name"), sortDirection,
    },
    test: FORCE,
    testParams: { applicationId: { kind: "person" }, taskId: { kind: "record", record: "task" } },
    person: "applicationId",
    notes: ["items.*.feedback"],
  }),

  // modules/warnings/warnings.service.ts:460-466. One intern's last 30 daily updates.
  "worklog.list": read({ params: { applicationId: id }, required: ["applicationId"], test: person("applicationId") }),

  // modules/checkins/checkins.service.ts:49-54. Without an applicationId a staff call reads nobody,
  // so it is required here. `reply` is what staff wrote back to the intern (:21).
  "checkin.list": read({
    params: { applicationId: id },
    required: ["applicationId"],
    test: person("applicationId"),
    person: "applicationId",
    notes: ["current.reply", "recent.*.reply"],
  }),

  // modules/warnings/warnings.service.ts:285-319. Worked out now; nothing is issued or sent.
  // policy.lastRun is the last daily check, which only ever covers real interns (:192).
  "warnings.overview": read({
    params: { batch, schedule },
    test: FORCE,
    notes: ["paused.*.pausedReason"],
    dropForTest: under("policy.lastRun", "checked", "due", "warned", "paused", "recommended", "failed"),
  }),

  // modules/warnings/warnings.service.ts:320-342; shapes :237-248. `apply` belongs to warnings.check,
  // which shares this block and issues a warning: never listed. A pause or leave reason is also the
  // note of its entry, and for a pause by hand the detail of that entry's reason (:168, :373, :407).
  "warnings.history": read({
    params: { applicationId: id },
    required: ["applicationId"],
    test: person("applicationId"),
    person: "applicationId",
    notes: ["standing.pausedReason", "standing.excusedReason", "rows.*.note", "rows.*.withdrawReason", "rows.*.reasons.*.detail"],
  }),

  // modules/queries/query.service.ts:117-135, :212. `taskId` is never accepted: it filters nothing and
  // switches the real/test filter off (:95, :120). `id` and `applicationId` filter, and switch it off too.
  // A link's access and overrides are maps by intern that hold a staff account id each
  // (modules/lifecycle/lifecycle.service.ts:787, :822, :858). Members come with their GitHub link
  // and login (query.service.ts:128), which are for one-person reads only.
  "project.list": read({
    params: {
      page, pageSize, id, applicationId: id, availableFor: id, status: oneOf(...PROJECT_STATUSES), programId: id, batch, noBatch: bool,
      search, query: search, sortField: oneOf("name", "status", "program", "dueOn", "createdOn", "progress"), sortDirection,
    },
    test: FORCE,
    testParams: { applicationId: { kind: "person" }, availableFor: { kind: "person" }, id: { kind: "record", record: "project" } },
    drop: ["items.*.links.*.access", "items.*.links.*.overrides", "items.*.members.*.github", "items.*.members.*.githubAccount"],
    dropByValue: [staffOnlyLinks("items.*.links.*")],
  }),

  // modules/lifecycle/lifecycle.service.ts:381-391. One project's plan text; the answer has no ids,
  // so for a test key only the check before the read protects it.
  "project.plan.get": read({ params: { projectId: id }, required: ["projectId"], test: record("projectId", "project") }),

  // modules/project-library/assignments.service.ts:545 → :174-210. People are always read in the
  // current mode (:92-98), so a real applicationId or teamId finds nothing in Test mode; the checks
  // refuse it before that.
  "assignment.suggest": read({
    params: { view: oneOf("team", "solo"), filter: oneOf("without", "low", "all"), programId: id, batch, applicationId: id, teamId: id, page, pageSize },
    test: FORCE,
    testParams: { applicationId: { kind: "person" }, teamId: { kind: "record", record: "team" } },
  }),

  // ---- Teams ----
  // modules/teams/teams.service.ts:377-400. The mode filter is always on (:386); projectId only narrows.
  // Without a status the list holds active teams. mentorId is a staff account id (:368).
  "team.list": read({
    params: { status: oneOf("Archived", "all"), batch, program: text(120), noProject: bool, projectId: id, search: searchCutAfterEscaping, page, pageSize },
    test: FORCE,
    drop: ["items.*.mentorId"],
  }),

  // modules/teams/teams.service.ts:401-421. Members with email, college and GitHub login (:121-129);
  // the login is a profile link, kept for one-person reads.
  "team.get": read({
    params: { id },
    required: ["id"],
    test: record("id", "team"),
    drop: ["mentorId", "members.*.githubLogin"],
  }),

  // modules/teams/teams.service.ts:422-440. Up to 5,000 tasks of one team.
  "team.tasks": read({ params: { id }, required: ["id"], test: record("id", "team") }),

  // modules/teams/teams.service.ts:465-470 → :339-352. Each row carries the intern's GitHub login (:350).
  "team.unassigned": read({
    params: { batch, program: text(120), search: searchCutAfterEscaping, page, pageSize },
    test: FORCE,
    drop: ["items.*.githubLogin"],
  }),

  // modules/teams/teams.service.ts:471-477. Counts only.
  "team.batches": read({ params: {}, test: FORCE }),

  // ---- Attendance ----
  // modules/attendance/attendance-setup.ts:453-475. No Zoom call. standupHost is the Zoom account
  // that hosts standups, or the one suggested for it (modules/attendance/team-standups.ts:633-638).
  // `events` counts every Zoom webhook the server received, from real meetings too. A team whose
  // standup could not be set up carries what Zoom said (team-standups.ts:234, :628).
  "attendance.setup": read({
    params: {},
    test: FORCE,
    drop: ["standupHost"],
    dropByValue: [zoomFailure("teams.*.plan.error")],
    dropForTest: ["events.total", "events.lastAt", "events.lastEvent"],
  }),

  // modules/attendance/attendance-records.ts:906 → :727-761. `rows` is never accepted: it returns up
  // to 50,000 per-person rows. With a seriesId the mode is not checked at all (:738).
  "attendance.report": read({
    params: { from: day, to: day, groupBy: oneOf("day", "week", "month", "intern", "batch"), schedule, batch, seriesId: id },
    test: FORCE,
    testParams: { seriesId: { kind: "record", record: "series" } },
  }),

  // modules/attendance/attendance-records.ts:905 → :678-724. No Zoom call. People nobody could match
  // to an intern (and staff who sat in) are listed by display name and email, and their group key
  // is that email, name or Zoom account (modules/attendance/attendance-identity.ts:101-106); the
  // suggestions are interns whose names look like theirs. What stays of each is when and how long
  // they were connected. override.byId is a staff account id (:978). A correction's reason is what
  // staff wrote about one person's absence. The notes of the sync with Zoom repeat what Zoom said
  // (:435-443); syncStatus beside them says how the sync stands.
  "attendance.session": read({
    params: { sessionId: id, schedule, batch },
    required: ["sessionId"],
    test: record("sessionId", "session"),
    drop: [
      ...under("unresolved.*", "groupKey", "names", "email", "suggestions"),
      ...under("guests.*", "groupKey", "names", "email", "suggestions"),
      "resolutions.*.groupKey", "items.*.override.byId",
      "session.syncMessage", "session.syncLog.*.message",
    ],
    notes: ["items.*.override.reason", "items.*.corrections.*.reason"],
  }),

  // modules/attendance/attendance-records.ts:897-904. `id` is the meeting series. No person rows.
  // Each session is shaped as in attendance.session (:652-659), sync notes included.
  "attendance.sessions": read({
    params: { id, from: day, to: day, limit: { type: "int", min: 1, max: 120 } },
    required: ["id"],
    test: record("id", "series"),
    drop: ["items.*.syncMessage", "items.*.syncLog.*.message"],
  }),

  // modules/attendance/team-standups.ts:494-498 → :112-118, :422-456. No Zoom call. The meeting id
  // and host email in it are never-keys. Five fields hold what Zoom said when setting the standup up,
  // registering someone, making the mentor's link or closing the room failed (:431, :448-451).
  "attendance.standup.get": read({
    params: { teamId: id },
    required: ["teamId"],
    test: record("teamId", "team"),
    dropByValue: ["plan.error", "standup.registrationError", "standup.closeError", "standup.join.error", "standup.failed.*.message"].map(zoomFailure),
  }),

  // modules/attendance/team-standups.ts:598-612. The handler itself requires the session to belong to
  // that team's standup (:599), so checking the team covers the session.
  "attendance.standup.session": read({
    params: { teamId: id, sessionId: id },
    required: ["teamId", "sessionId"],
    test: record("teamId", "team"),
  }),
});
