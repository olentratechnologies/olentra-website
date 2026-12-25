import { expect, test } from "bun:test";
import { createAiReviews } from "../../src/modules/ai-review/ai-review.service";
import { createAssignmentAi } from "../../src/modules/ai-review/assignment-ai.service";
import { failurePrefix } from "../../src/modules/ai-review/assignment-failures";
import { TransientAiError } from "../../src/modules/ai-review/groq";
import { consistencyConcerns } from "../../src/modules/ai-review/review";
import { isoWeek } from "../../src/modules/checkins/weeks";
import { createLifecycle } from "../../src/modules/lifecycle/lifecycle.service";
import { createOfferSchedules } from "../../src/modules/lifecycle/offer-schedules";
import { STAFF_API_READS, type ParamSpec, type ReadRule, type ValueRule } from "../../src/modules/staff-access/read-table";
import { applyValueRules, removeNeverFields, removePaths } from "../../src/modules/staff-access/redact";
import { TEAM_READ_METHODS, TEAM_WRITE_METHODS } from "../../src/modules/teams/team-methods";
import { createInternshipDomain, type Principal } from "./domain";
import { createMemoryDb, matches } from "./memory-mongo";

// The read table is the one control that keeps the staff API read-only. The first half of this
// file writes the table out a second time on purpose: a change to it has to be made here as well,
// by someone who has read the handler. The second half runs every listed method for real, on the
// in-memory stand-in for the database, to check what the table says about each handler.

/** The read table planned for version 1: the 53 methods, each with the param names the staff API accepts. */
const PARAMS: Record<string, string> = {
  "program.batches": "",
  "program.list": "",
  "program.get": "id",
  "insights.staff": "batch schedule",
  "intern.public": "",
  "application.list": "aiRecommendation aiResume aiReviewStatus aiReviewedFrom aiReviewedTo aiScoreMax aiScoreMin assignee assignment batch bookmarked dateFrom dateTo facets page pageSize programId query schedule search skill sortDirection sortField status video videosFirst withoutOffer",
  "application.get": "id",
  "application.emails": "applicationId",
  "application.workflow": "applicationId",
  "application.resume": "applicationId",
  "application.aiReview": "applicationId",
  "application.unprocessed": "batch schedule",
  "review.list": "applicationId",
  "email.log": "from kind page pageSize q status to",
  "email.progress": "since",
  "offer.list": "agreement batch currentOnly page pageSize schedule search sort status type",
  "offer.versions": "applicationId",
  "offer.extendable": "batch days schedule",
  "offer.expiredNotices": "batch schedule",
  "onboarding.pending": "batch schedule",
  "onboarding.reviewQueue": "batch schedule",
  "handbook.list": "batch includeTemplate schedule",
  "handbook.get": "id version",
  "handbook.tracking": "batch id schedule",
  "publicAssignment.submissions": "assignmentId batch schedule",
  "publicAssignment.forApplication": "applicationId",
  "publicAssignment.aiReview": "id",
  "publicAssignment.list": "batch schedule",
  "resource.list": "",
  "template.list": "",
  "certificate.list": "batch page pageSize programId query schedule search sortDirection sortField status",
  "certificate.verify": "number",
  "intern.list": "batch eligible page pageSize programId query schedule search sortDirection sortField status",
  "task.list": "applicationId kind page pageSize programId projectId query search sortDirection sortField status",
  "submission.list": "applicationId page pageSize programId projectId query search sortDirection sortField status taskId",
  "worklog.list": "applicationId",
  "checkin.list": "applicationId",
  "warnings.overview": "batch schedule",
  "warnings.history": "applicationId",
  "project.list": "applicationId availableFor batch id noBatch page pageSize programId query search sortDirection sortField status",
  "project.plan.get": "projectId",
  "assignment.suggest": "applicationId batch filter page pageSize programId teamId view",
  "team.list": "batch noProject page pageSize program projectId search status",
  "team.get": "id",
  "team.tasks": "id",
  "team.unassigned": "batch page pageSize program search",
  "team.batches": "",
  "attendance.setup": "",
  "attendance.report": "batch from groupBy schedule seriesId to",
  "attendance.session": "batch schedule sessionId",
  "attendance.sessions": "from id limit to",
  "attendance.standup.get": "teamId",
  "attendance.standup.session": "sessionId teamId",
};

/** The Test-mode wall as planned: what a Test-mode key may do with each method. */
const WALL: Record<string, string> = {
  "program.batches": "force", "insights.staff": "force", "application.list": "force", "application.unprocessed": "force",
  "offer.list": "force", "offer.extendable": "force", "offer.expiredNotices": "force", "onboarding.pending": "force", "onboarding.reviewQueue": "force",
  "handbook.list": "force", "handbook.tracking": "force", "publicAssignment.submissions": "force", "publicAssignment.list": "force",
  "certificate.list": "force", "intern.list": "force", "warnings.overview": "force", "assignment.suggest": "force",
  "team.list": "force", "team.unassigned": "force", "team.batches": "force", "attendance.setup": "force",
  "task.list": "force", "submission.list": "force", "project.list": "force", "attendance.report": "force",

  "application.get": "person id",
  "application.emails": "person applicationId", "application.workflow": "person applicationId", "application.resume": "person applicationId",
  "application.aiReview": "person applicationId", "review.list": "person applicationId", "offer.versions": "person applicationId",
  "publicAssignment.forApplication": "person applicationId", "checkin.list": "person applicationId", "warnings.history": "person applicationId",
  "worklog.list": "person applicationId",

  "project.plan.get": "record projectId project",
  "team.get": "record id team", "team.tasks": "record id team",
  "attendance.standup.get": "record teamId team", "attendance.standup.session": "record teamId team",
  "attendance.sessions": "record id series", "attendance.session": "record sessionId session",
  "publicAssignment.aiReview": "record id handIn",

  "intern.public": "content", "resource.list": "content", "template.list": "content", "handbook.get": "content", "program.list": "content", "program.get": "content",

  "email.log": "refuse", "email.progress": "refuse",
  "certificate.verify": "verify",
};

/** The id params a Test-mode key may send on a "force" method, and what each must be proved to be. */
const WALL_PARAMS: Record<string, string> = {
  "task.list": "applicationId=person",
  "submission.list": "applicationId=person taskId=record:task",
  "project.list": "applicationId=person availableFor=person id=record:project",
  "attendance.report": "seriesId=record:series",
  "assignment.suggest": "applicationId=person teamId=record:team",
};

/** The seven list reads that have no paging of their own, and where their rows are. */
const UNPAGED: Record<string, string> = {
  "publicAssignment.submissions": "items", "application.unprocessed": "items", "onboarding.reviewQueue": "items", "onboarding.pending": "items",
  "offer.extendable": "items", "offer.expiredNotices": "items", "handbook.tracking": "items",
};

/** The reads that take `include` (contact, notes), and the param that names the one person. */
const ONE_PERSON: Record<string, string> = {
  "application.get": "id", "application.workflow": "applicationId", "application.aiReview": "applicationId", "review.list": "applicationId",
  "offer.versions": "applicationId", "publicAssignment.forApplication": "applicationId", "checkin.list": "applicationId", "warnings.history": "applicationId",
  "submission.list": "applicationId",
};
/** Lists that take `include` only once they are narrowed to one person: the param is optional, and a Test-mode key must prove it. */
const ONE_PERSON_WHEN_NARROWED = ["submission.list"];

/** The searches whose handlers escape first and cut afterwards, so only half the usual length is safe (see the read table). */
const SHORT_SEARCHES = ["application.list.search", "application.list.query", "team.list.search", "team.unassigned.search"];

const methods = Object.keys(STAFF_API_READS);
const rules = Object.entries(STAFF_API_READS);
const names = (rule: ReadRule) => Object.keys(rule.params);
const pathLists = (rule: ReadRule) => [rule.drop, rule.contact, rule.notes, rule.dropForTest].map(list => list || []);
const allPaths = (rule: ReadRule) => pathLists(rule).flat();
const valueRules = (rule: ReadRule) => [...(rule.dropByValue || []), ...(rule.notesByValue || [])];
const wall = (rule: ReadRule) => [rule.test.kind, "param" in rule.test ? rule.test.param : "", "record" in rule.test ? rule.test.record : ""].filter(Boolean).join(" ");

test("the read table holds exactly the 53 planned methods", () => {
  expect(Object.keys(PARAMS)).toHaveLength(53);
  expect([...methods].sort()).toEqual(Object.keys(PARAMS).sort());
});

test("each method accepts exactly the pinned param names", () => {
  for (const [method, rule] of rules) expect(`${method}: ${names(rule).sort().join(" ")}`).toBe(`${method}: ${PARAMS[method]}`);
});

test("no method accepts a param that switches a filter off, writes, or calls an outside service", () => {
  const never = ["testMode", "signedFrom", "apply", "refresh", "opened", "rows", "scope", "confirm", "force", "dryRun"];
  for (const [method, rule] of rules) {
    const listed = [...names(rule), ...(rule.required || []), ...Object.keys(rule.testParams || {}), ...(rule.person ? [rule.person] : [])];
    for (const name of never) expect(`${method} ${listed.includes(name) ? name : ""}`.trim()).toBe(method);
  }
  // In the query service any of these three turns the real/test filter off (query.service.ts:95),
  // and these four filter nothing on their method, so they would hand back every record.
  expect(names(STAFF_API_READS["task.list"]!)).not.toContain("id");
  expect(names(STAFF_API_READS["task.list"]!)).not.toContain("taskId");
  expect(names(STAFF_API_READS["submission.list"]!)).not.toContain("id");
  expect(names(STAFF_API_READS["project.list"]!)).not.toContain("taskId");
  // Lists that never filter by one record take no record id at all.
  for (const method of ["intern.list", "certificate.list"]) for (const name of ["id", "taskId", "applicationId"]) expect(names(STAFF_API_READS[method]!)).not.toContain(name);
});

test("no listed method is a team write, and every team method listed is a team read", () => {
  for (const method of methods) {
    expect(TEAM_WRITE_METHODS.has(method)).toBe(false);
    if (method.startsWith("team.")) expect(TEAM_READ_METHODS.has(method)).toBe(true);
  }
});

test("methods the plan keeps out are not listed", () => {
  const keptOut = ["intern.snapshot", "quidlo.list", "slack.list", "slack.overview", "warnings.check", "preview.read", "testAccount.portalLink", "batchWelcome.hostLink", "message.list", "notification.list", "audit.list", "analytics.get", "application.update", "agentKey.create", "notification.markRead", "team.update", "program.previewToken"];
  for (const method of keptOut) expect(methods).not.toContain(method);
  for (const method of methods) expect(method).not.toMatch(/^(github|activity|staff|role|agentKey|slack|quidlo|testAccount|batchWelcome)\.|previewToken$/);
});

test("every method has one Test-mode rule, and it is the planned one", () => {
  expect(Object.keys(WALL).sort()).toEqual(Object.keys(PARAMS).sort());
  for (const [method, rule] of rules) expect(`${method}: ${wall(rule)}`).toBe(`${method}: ${WALL[method]}`);
});

test("a rule that names a person or a record names a required param", () => {
  for (const [method, rule] of rules) {
    if (rule.test.kind !== "person" && rule.test.kind !== "record") continue;
    expect(names(rule)).toContain(rule.test.param);
    expect(rule.required || []).toContain(rule.test.param);
    // The check looks one record up by its id, so the param has to be an id.
    expect(`${method}: ${rule.params[rule.test.param]?.type}`).toBe(`${method}: id`);
  }
});

test("id params on a force method are checked exactly as pinned", () => {
  const pinned = (rule: ReadRule) => Object.entries(rule.testParams || {}).map(([name, check]) => `${name}=${check.kind}${"record" in check ? `:${check.record}` : ""}`).sort().join(" ");
  for (const [method, rule] of rules) {
    expect(`${method}: ${pinned(rule)}`).toBe(`${method}: ${WALL_PARAMS[method] || ""}`);
    if (!rule.testParams) continue;
    expect(rule.test.kind).toBe("force");
    for (const name of Object.keys(rule.testParams)) {
      expect(names(rule)).toContain(name);
      expect(rule.params[name]?.type).toBe("id");
    }
  }
});

test("on a force method every id param that names a person or a record has a check", () => {
  // These ids only narrow a list that stays filtered by mode, or name shared content (a role, a
  // handbook, an assignment definition): nothing to prove.
  const narrowOnly: Record<string, string[]> = {
    "application.list": ["programId"], "certificate.list": ["programId"], "intern.list": ["programId"],
    "task.list": ["programId", "projectId"], "submission.list": ["programId", "projectId"], "project.list": ["programId"],
    "assignment.suggest": ["programId"], "team.list": ["projectId"], "handbook.tracking": ["id"], "publicAssignment.submissions": ["assignmentId"],
  };
  for (const [method, rule] of rules) {
    if (rule.test.kind !== "force") continue;
    const ids = names(rule).filter(name => rule.params[name]!.type === "id");
    const unchecked = ids.filter(name => !rule.testParams?.[name]).sort();
    expect(`${method}: ${unchecked.join(" ")}`).toBe(`${method}: ${(narrowOnly[method] || []).sort().join(" ")}`);
  }
});

test("only the seven unpaged list reads can be sliced, and each names its row list", () => {
  const sliced = Object.fromEntries(rules.filter(([, rule]) => rule.rows !== undefined).map(([method, rule]) => [method, rule.rows]));
  expect(sliced).toEqual(UNPAGED);
  for (const [method, rule] of rules) {
    if (rule.rows === undefined) continue;
    expect(rule.rows).toMatch(/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)*$/);
    // A read with paging of its own is never sliced a second time.
    expect(`${method}: ${names(rule).filter(name => name === "page" || name === "pageSize").join(" ")}`).toBe(`${method}: `);
  }
});

test("include is accepted only on the pinned one-person reads", () => {
  const withPerson = Object.fromEntries(rules.filter(([, rule]) => rule.person !== undefined).map(([method, rule]) => [method, rule.person]));
  expect(withPerson).toEqual(ONE_PERSON);
  for (const [method, rule] of rules) {
    if (rule.person === undefined) continue;
    expect(names(rule)).toContain(rule.person);
    expect(rule.params[rule.person]).toEqual({ type: "id" });
    expect((rule.contact || []).length + (rule.notes || []).length + (rule.notesByValue || []).length).toBeGreaterThan(0);
    if (ONE_PERSON_WHEN_NARROWED.includes(method)) {
      // Without the param the read lists many people, and the staff API refuses include for it.
      expect(rule.required || []).not.toContain(rule.person);
      expect(`${method}: ${wall(rule)} ${rule.testParams?.[rule.person]?.kind}`).toBe(`${method}: force person`);
      continue;
    }
    expect(rule.required || []).toContain(rule.person);
    // The same param a Test-mode key must prove is a test account, so include never reaches anyone else.
    expect(`${method}: ${wall(rule)}`).toBe(`${method}: person ${rule.person}`);
  }
  expect(ONE_PERSON_WHEN_NARROWED.every(method => ONE_PERSON[method] !== undefined)).toBe(true);
});

test("every required name is a param", () => {
  for (const [, rule] of rules) for (const name of rule.required || []) expect(names(rule)).toContain(name);
});

test("param specs are well formed", () => {
  const check = (method: string, name: string, spec: ParamSpec) => {
    const where = `${method}.${name}`;
    expect(name).toMatch(/^[A-Za-z][A-Za-z0-9]*$/);
    if (spec.type === "enum" || spec.type === "enumList") {
      expect(`${where} ${spec.values.length > 0}`).toBe(`${where} true`);
      expect(new Set(spec.values).size).toBe(spec.values.length);
      for (const value of spec.values) expect(typeof value === "string" && value.length > 0 && value === value.trim()).toBe(true);
    }
    if (spec.type === "enumList") expect(spec.max >= 1 && spec.max <= spec.values.length).toBe(true);
    if (spec.type === "int") expect(`${where} ${Number.isInteger(spec.min) && Number.isInteger(spec.max) && spec.min <= spec.max && spec.min >= 0}`).toBe(`${where} true`);
    if (spec.type === "text") expect(`${where} ${Number.isInteger(spec.max) && spec.max >= 1 && spec.max <= 120}`).toBe(`${where} true`);
    expect(["id", "text", "enum", "int", "bool", "day", "instant", "enumList"]).toContain(spec.type);
  };
  for (const [method, rule] of rules) for (const [name, spec] of Object.entries(rule.params)) check(method, name, spec);
});

test("paging has the same range everywhere, and only offer.list takes a list of values", () => {
  for (const [method, rule] of rules) {
    if (rule.params.page) expect(rule.params.page).toEqual({ type: "int", min: 1, max: 100_000 });
    if (rule.params.pageSize) expect(rule.params.pageSize).toEqual({ type: "int", min: 1, max: 100 });
    expect(`${method}: ${Boolean(rule.params.page)}`).toBe(`${method}: ${Boolean(rule.params.pageSize)}`);
    for (const [name, spec] of Object.entries(rule.params)) if (spec.type === "enumList") expect(`${method}.${name}`).toBe("offer.list.status");
  }
  expect(STAFF_API_READS["offer.list"]!.params.status).toEqual({ type: "enumList", values: ["Open", "Accepted", "Declined", "Expired", "Withdrawn", "Superseded"], max: 6 });
});

test("the limits copied from the handlers are pinned", () => {
  const spec = (method: string, name: string) => STAFF_API_READS[method]!.params[name];
  expect(spec("offer.extendable", "days")).toEqual({ type: "int", min: 1, max: 30 });
  expect(spec("attendance.sessions", "limit")).toEqual({ type: "int", min: 1, max: 120 });
  expect(spec("application.list", "aiScoreMin")).toEqual({ type: "int", min: 0, max: 10 });
  expect(spec("application.list", "aiScoreMax")).toEqual({ type: "int", min: 0, max: 10 });
  expect(spec("application.list", "skill")).toEqual({ type: "text", max: 80 });
  expect(spec("application.list", "status")).toEqual({ type: "enum", values: ["Applied", "Under Review", "Shortlisted", "Selected", "Joined", "Rejected", "Declined", "Withdrawn"] });
  expect(spec("team.list", "status")).toEqual({ type: "enum", values: ["Archived", "all"] });
  expect(spec("task.list", "kind")).toEqual({ type: "enum", values: ["project", "task", "work"] });
  expect(spec("attendance.report", "groupBy")).toEqual({ type: "enum", values: ["day", "week", "month", "intern", "batch"] });
  expect(spec("email.log", "from")).toEqual({ type: "instant" });
  expect(spec("email.progress", "since")).toEqual({ type: "instant" });
  for (const [method, rule] of rules) {
    if (rule.params.schedule) expect(`${method}: ${JSON.stringify(rule.params.schedule)}`).toBe(`${method}: ${JSON.stringify({ type: "enum", values: ["full_time", "part_time"] })}`);
    if (rule.params.batch) expect(rule.params.batch).toEqual({ type: "text", max: 120 });
    if (rule.params.sortDirection) expect(rule.params.sortDirection).toEqual({ type: "enum", values: ["asc", "desc"] });
    for (const name of ["search", "query", "q"]) if (rule.params[name]) expect(`${method}.${name}: ${JSON.stringify(rule.params[name])}`).toBe(`${method}.${name}: ${JSON.stringify({ type: "text", max: SHORT_SEARCHES.includes(`${method}.${name}`) ? 60 : 120 })}`);
  }
  for (const search of SHORT_SEARCHES) expect(spec(search.slice(0, search.lastIndexOf(".")), search.slice(search.lastIndexOf(".") + 1))).toEqual({ type: "text", max: 60 });
});

test("result paths follow the path syntax", () => {
  const syntax = /^(\*|[A-Za-z][A-Za-z0-9_]*)(\.(\*|[A-Za-z][A-Za-z0-9_]*))*$/;
  for (const [method, rule] of rules) {
    for (const path of allPaths(rule)) {
      expect(`${method} ${path} ${syntax.test(path)}`).toBe(`${method} ${path} true`);
      // A path ending in "*" would empty a whole list, and "*.*" has no meaning.
      expect(path.endsWith("*") || path.includes("*.*")).toBe(false);
    }
    const all = allPaths(rule);
    expect(`${method}: ${all.length - new Set(all).size} repeated`).toBe(`${method}: 0 repeated`);
    // A value rule's path leads to what the rule looks at, so it may end in "*" (every entry of a list).
    for (const item of valueRules(rule)) {
      expect(`${method} ${item.path} ${syntax.test(item.path) && !item.path.includes("*.*")}`).toBe(`${method} ${item.path} true`);
      if ("where" in item) {
        expect(/^[A-Za-z][A-Za-z0-9_]*$/.test(item.where) && item.remove.length > 0 && item.remove.every(name => /^[A-Za-z][A-Za-z0-9_]*$/.test(name) && name !== item.where)).toBe(true);
        expect(item.is.length > 0 && new Set(item.is).size === item.is.length).toBe(true);
      } else {
        // The replacement gives nothing of the original away: it is a sentence of its own, not a cut of the text.
        expect(item.becomes.length > 0 && item.becomes.endsWith(".")).toBe(true);
        expect(item.startsWith === "" || !item.becomes.startsWith(item.startsWith)).toBe(true);
      }
    }
  }
});

test("the fields that must never leave are pinned", () => {
  const drops = (method: string) => STAFF_API_READS[method]!.drop || [];
  const receipt = (at: string) => ["applicationId", "offerId", "method", "policyIds", "digest", "acknowledgement"].map(name => `${at}.${name}`);
  // Signed image links and image ids.
  expect(drops("program.get")).toEqual(expect.arrayContaining(["media", "draft.seo.ogImageId", "draft.gallery.*.mediaId", "published.seo.ogImageId", "published.gallery.*.mediaId"]));
  // What the AI read off a resume about how to reach the person.
  expect(drops("application.aiReview")).toEqual(["outcome.result.candidate"]);
  expect(drops("application.resume")).toEqual(["resume.id"]);
  expect(drops("handbook.tracking")).toEqual(["items.*.acknowledgement.name"]);
  expect(drops("attendance.setup")).toEqual(["standupHost"]);
  // The other applicant in a "possible copy" note: by name, by id, and inside the first concern.
  // `error` is what the AI service said when the last try failed.
  expect(drops("publicAssignment.aiReview")).toEqual(["error", "outcome.copyOf.applicationId", "outcome.copyOf.name", "outcome.result.concerns"]);
  // A policy receipt keeps its date and versions only.
  expect(drops("offer.list")).toEqual(expect.arrayContaining(["items.*.createdBy", ...receipt("items.*.policyAcceptance")]));
  expect(drops("offer.versions")).toEqual(expect.arrayContaining(["*.createdBy", "*.acceptedBy", ...receipt("*.policyAcceptance")]));
  expect(drops("application.workflow")).toEqual(expect.arrayContaining([
    "offer.createdBy", "offer.acceptedBy", ...receipt("offer.policyAcceptance"), ...receipt("offer.pendingRevision.policyAcceptance"),
    "onboarding.documents.*.attachmentId", "intern.mentorId", "intern.standing.pausedBy.id",
  ]));
  expect(drops("onboarding.reviewQueue")).toEqual(["items.*.documents.*.attachmentId"]);
  // Staff account ids kept under other names.
  expect(drops("application.list")).toEqual(expect.arrayContaining(["items.*.assignedTo", "items.*.bookmarkedBy", "items.*.testSubmittedBy"]));
  // The person's accounts with outside services: their place in the Slack workspace, and the number of their GitHub account.
  expect(drops("application.list")).toEqual(expect.arrayContaining(["items.*.slackAccount", "items.*.slackUnlinked", "items.*.slackAccountPrevious", "items.*.githubAccount"]));
  expect(drops("application.get")).toEqual(["assignedTo", "bookmarkedBy", "testSubmittedBy", "slackAccount", "slackUnlinked", "slackAccountPrevious", "githubAccount.id"]);
  expect(drops("review.list")).toEqual(["reviews.*.reviewerId", "mine.reviewerId"]);
  expect(drops("publicAssignment.submissions")).toEqual(expect.arrayContaining(["items.*.sentBy", "items.*.review.reviewerId"]));
  expect(drops("publicAssignment.forApplication")).toEqual(["items.*.sentBy", "items.*.review.reviewerId"]);
  expect(drops("intern.list")).toEqual(expect.arrayContaining(["items.*.mentorId", "items.*.standing.pausedBy.id"]));
  expect(drops("team.list")).toEqual(["items.*.mentorId"]);
  expect(drops("team.get")).toEqual(expect.arrayContaining(["mentorId"]));
  expect(drops("project.list")).toEqual(expect.arrayContaining(["items.*.links.*.access", "items.*.links.*.overrides"]));
  expect(drops("attendance.session")).toEqual(expect.arrayContaining(["items.*.override.byId"]));
  // People in a meeting whom nobody matched to an intern.
  for (const list of ["unresolved", "guests"]) expect(drops("attendance.session")).toEqual(expect.arrayContaining(["groupKey", "names", "email", "suggestions"].map(name => `${list}.*.${name}`)));
  expect(drops("attendance.session")).toEqual(expect.arrayContaining(["resolutions.*.groupKey"]));
  // What Zoom said during a sync, word for word.
  expect(drops("attendance.session")).toEqual(expect.arrayContaining(["session.syncMessage", "session.syncLog.*.message"]));
  expect(drops("attendance.sessions")).toEqual(["items.*.syncMessage", "items.*.syncLog.*.message"]);
});

test("the value rules are pinned: what goes because of what a value says", () => {
  const pinned = (list: "dropByValue" | "notesByValue") => Object.fromEntries(rules.filter(([, rule]) => rule[list]).map(([method, rule]) => [method, rule[list]]));
  const timeline = (path: string): ValueRule => ({ path, where: "title", is: ["Internship offer accepted in person", "Offer sent", "Instant offer sent", "Offer schedule revision proposed", "Offer revision withdrawn", "Interview cancelled"], remove: ["detail"] });
  const failedReview = (path: string): ValueRule => ({ path, startsWith: "The AI review failed: ", becomes: "The AI review failed." });
  const failedStep = (path: string): ValueRule => ({ path, startsWith: "", becomes: "This step failed. The dashboard shows what went wrong." });
  const staffOnly: ValueRule = { path: "items.*.links.*", where: "visibleToInterns", is: [false], remove: ["url", "note"] };
  // Staff-typed timeline text is a note: gone from the list, and from one application unless notes are asked for.
  expect(pinned("notesByValue")).toEqual({ "application.list": [timeline("items.*.history.*")], "application.get": [timeline("history.*")] });
  expect(pinned("dropByValue")).toEqual({
    "application.aiReview": [
      { path: "outcome.result.concerns.*", startsWith: "The name on the resume (", becomes: "The name on the resume doesn't match the applicant. Check the right file was uploaded." },
      { path: "outcome.result.concerns.*", startsWith: "The resume email (", becomes: "The resume email differs from the application email." },
      failedReview("outcome.reason"),
    ],
    "publicAssignment.aiReview": [failedReview("outcome.reason"), failedReview("outcome.facts.repo.reason")],
    "task.list": [staffOnly],
    "project.list": [staffOnly],
    "attendance.setup": [failedStep("teams.*.plan.error")],
    "attendance.standup.get": ["plan.error", "standup.registrationError", "standup.closeError", "standup.join.error", "standup.failed.*.message"].map(failedStep),
  });
  // The reviews write this beginning themselves; if they reword it, the rule above must follow.
  expect(failurePrefix).toBe("The AI review failed: ");
});

test("profile links are taken out of every read that lists several people", () => {
  const drops = (method: string) => STAFF_API_READS[method]!.drop || [];
  expect(drops("application.list")).toEqual(expect.arrayContaining(["linkedin", "linkedinKey", "github", "githubAccount", "videoUrl", "withdrawalReason"].map(name => `items.*.${name}`)));
  expect(drops("intern.list")).toEqual(expect.arrayContaining(["linkedin", "github", "videoUrl"].map(name => `items.*.application.${name}`)));
  expect(drops("publicAssignment.submissions")).toEqual(expect.arrayContaining(["items.*.github", "items.*.linkedin", "items.*.videoUrl"]));
  expect(drops("project.list")).toEqual(expect.arrayContaining(["items.*.members.*.github", "items.*.members.*.githubAccount"]));
  expect(drops("team.get")).toEqual(expect.arrayContaining(["members.*.githubLogin"]));
  expect(drops("team.unassigned")).toEqual(["items.*.githubLogin"]);
});

test("phone, location and staff notes are pinned wherever a result carries them", () => {
  const contact = Object.fromEntries(rules.filter(([, rule]) => rule.contact).map(([method, rule]) => [method, rule.contact]));
  expect(contact).toEqual({
    "application.list": ["items.*.phone", "items.*.location"],
    "application.get": ["phone", "location"],
    "application.workflow": ["onboarding.phone", "onboarding.location"],
    "application.aiReview": ["outcome.result.links"],
    "onboarding.reviewQueue": ["items.*.details.phone", "items.*.details.location"],
  });
  const notes = Object.fromEntries(rules.filter(([, rule]) => rule.notes).map(([method, rule]) => [method, rule.notes]));
  expect(notes).toEqual({
    "application.list": ["items.*.notes", "items.*.internalNotes"],
    "application.get": ["notes", "internalNotes"],
    "application.workflow": ["offer.agreementNote", "onboarding.documents.*.note", "intern.standing.pausedReason", "intern.standing.excusedReason"],
    "review.list": ["reviews.*.comment", "mine.comment"],
    "offer.versions": ["*.agreementNote"],
    "onboarding.reviewQueue": ["items.*.documents.*.note"],
    "publicAssignment.submissions": ["items.*.review.notes"],
    "publicAssignment.forApplication": ["items.*.review.notes"],
    "intern.list": ["items.*.standing.pausedReason", "items.*.standing.excusedReason"],
    "submission.list": ["items.*.feedback"],
    "checkin.list": ["current.reply", "recent.*.reply"],
    "warnings.overview": ["paused.*.pausedReason"],
    "warnings.history": ["standing.pausedReason", "standing.excusedReason", "rows.*.note", "rows.*.withdrawReason", "rows.*.reasons.*.detail"],
    "attendance.session": ["items.*.override.reason", "items.*.corrections.*.reason"],
  });
});

test("real numbers inside shared content are pinned for Test-mode keys", () => {
  const forTest = Object.fromEntries(rules.filter(([, rule]) => rule.dropForTest).map(([method, rule]) => [method, rule.dropForTest]));
  expect(forTest).toEqual({
    "program.list": ["items.*.applications", "items.*.interns"],
    "program.get": ["applications", "interns"],
    "handbook.get": ["versions.*.acknowledgements"],
    "warnings.overview": ["checked", "due", "warned", "paused", "recommended", "failed"].map(name => `policy.lastRun.${name}`),
    "attendance.setup": ["events.total", "events.lastAt", "events.lastEvent"],
  });
});

test("the table cannot be changed while the server runs, and has no inherited names", () => {
  expect(Object.isFrozen(STAFF_API_READS)).toBe(true);
  for (const name of ["constructor", "toString", "hasOwnProperty", "__proto__", "valueOf"]) {
    expect((STAFF_API_READS as Record<string, unknown>)[name]).toBeUndefined();
    expect(name in STAFF_API_READS).toBe(false);
  }
  for (const [, rule] of rules) {
    expect(Object.isFrozen(rule) && Object.isFrozen(rule.params) && Object.isFrozen(rule.test)).toBe(true);
    for (const spec of Object.values(rule.params)) expect(Object.isFrozen(spec) && (!("values" in spec) || Object.isFrozen(spec.values))).toBe(true);
    for (const list of [rule.required, rule.drop, rule.contact, rule.notes, rule.dropForTest, rule.dropByValue, rule.notesByValue]) if (list) expect(Object.isFrozen(list)).toBe(true);
    for (const item of valueRules(rule)) expect(Object.isFrozen(item) && (!("where" in item) || (Object.isFrozen(item.is) && Object.isFrozen(item.remove)))).toBe(true);
    for (const lookup of [rule.params, rule.testParams]) {
      if (!lookup) continue;
      expect(Object.isFrozen(lookup)).toBe(true);
      for (const name of ["constructor", "toString", "__proto__"]) {
        expect((lookup as Record<string, unknown>)[name]).toBeUndefined();
        expect(name in lookup).toBe(false);
      }
    }
  }
});

// ---- The table against the handlers -------------------------------------------------------------
//
// Everything above checks the table against itself. From here each listed method is run for real
// through `execute`, as an admin, on the in-memory stand-in for the database, to check the four
// things the table claims about a handler: reading changes nothing; the handler reads the listed
// params (and which other names it looks at); a "force" method leaves real people out when
// testMode is set; and each listed field sits where its path says, so that what the staff API
// takes out (with the helpers in redact.ts) is really what must not leave.
//
// The stand-in answers every aggregation with nothing. So intern.list, task.list, submission.list,
// project.list, certificate.list, insights.staff and team.batches answer with nothing in them here,
// and project.plan.get finds no project. For those the param check still holds (params are read
// while the query is built), and their mode filter is checked in the query they send; what they
// return, and so their result paths, was checked by reading the handlers
// (modules/queries/query.service.ts for the five lists).

const admin: Principal = { id: "ACC-admin", role: "company", staffRole: "admin", name: "Asha Admin", email: "admin@example.com", applicationId: null, sessionVersion: 1 };
const applicationId = (n: number) => `OL-00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const MEERA = applicationId(1), KABIR = applicationId(2), LINA = applicationId(3), OMAR = applicationId(4), TARA = applicationId(5);
const DEV = applicationId(6), NIKHIL = applicationId(7), HARI = applicationId(8), WREN = applicationId(9), TESTER = applicationId(99);
const REAL_PEOPLE = [MEERA, KABIR, LINA, OMAR, TARA, DEV, NIKHIL, HARI, WREN];
const mediaId = (n: number) => `MED-00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const SESSION = "ATSN-ATS-1-2026-12-01", TEAM_SESSION = "ATSN-ATS-TEAM-1-2026-12-01";
const CERTIFICATE = "OLENTRA-00000000-0000-4000-8000-0000000000c1";
/** A link the interns on a project or task can see, and one for staff only, as modules/lifecycle/link-input.ts saves them. */
const SHARED_LINK = { id: "LNK-shared", kind: "docs", label: "Spec", url: "https://docs.example.com/spec", note: "Start here.", visibleToInterns: true };
const STAFF_ONLY_LINK = { id: "LNK-staff", kind: "environment", label: "Admin panel", url: "https://admin.example.com/panel?token=STAFF-ONLY-CANARY", note: "Sign in with STAFF-ONLY-CANARY.", visibleToInterns: false };

/** What an outside service said when a call to it failed, as the portal stores it: word for word, ids and addresses included. */
const zoomSaid = (action: string, detail: string) => `${action} failed (404: ${detail}).`;
const AI_SERVICE_SAID = "Groq rejected the request (HTTP 413): Request too large for model `review-model` in organization `org_VENDORCANARY` service tier `on_demand`.";

/**
 * A small program with one person in each state the reads care about. Meera is an active intern in
 * a team; Nikhil was enrolled in person and is now paused; Kabir waits for onboarding approval;
 * Lina handed in an assignment; Omar and Tara have unanswered offers (open, and expired); Dev has
 * not started onboarding; Hari is in no team; Wren withdrew. "Test Person" is the one test account.
 */
function world() {
  const store = createMemoryDb();
  const used = new Set<string>(), watched = new Set<string>(), queries: { collection: string; pipeline: Record<string, any>[] }[] = [];
  const collection = store.db.collection;
  // The stand-in runs no aggregation, so each one is kept here for the tests to read instead.
  store.db.collection = ((name: string) => {
    const found = collection(name);
    if (!watched.has(name)) (found as any).aggregate = (pipeline: Record<string, any>[] = []) => { queries.push({ collection: name, pipeline }); return { toArray: async () => [] }; };
    watched.add(name); used.add(name);
    return found;
  }) as typeof collection;
  const seed = (name: string, docs: Record<string, any>[]) => { used.add(`test_${name}`); store.seed(`test_${name}`, docs); };
  const now = Date.now(), at = (days: number) => new Date(now + days * 86_400_000).toISOString();

  /** Timeline entries as the portal writes them: a title, and a detail that is sometimes what a staff member typed. */
  const timeline = (...entries: [string, string][]) => entries.map(([title, detail], index) => ({ id: `HST-${index + 1}`, title, detail, date: at(-60 + index) }));
  const person = (id: string, name: string, status: string, extra: Record<string, any> = {}) => ({
    _id: id, name, email: `${name.split(" ")[0]!.toLowerCase()}@example.com`, programId: "software-engineer", program: "Software Engineer Intern", schedule: "full_time", batch: "Batch 1",
    status, appliedOn: "2026-10-01", version: 1, college: "Example College", phone: "+91 90000 00000", location: "Pune", skills: ["React"], bio: "Likes building things.",
    linkedin: "https://www.linkedin.com/in/profile-link", linkedinKey: "profile-link", github: "https://github.com/profile-link", githubAccount: { id: 987650001, login: "profile-link", connectedOn: at(-30) },
    // What the Slack sync keeps on an application: the account linked now, one unlinked by hand, and the one from an earlier workspace.
    slackAccount: { id: "U0SLACKNOW", email: "slack-now@example.com", name: "Slack Display Name", linkedOn: at(-20), linkedBy: "email", welcomedOn: at(-20) },
    slackUnlinked: { id: "U0SLACKGONE", on: at(-25) },
    slackAccountPrevious: { teamId: "T0SLACKTEAM", account: { id: "U0SLACKPREV", email: "slack-before@example.com", name: "Slack Old Name", linkedOn: at(-90), linkedBy: "staff" }, switchedOn: at(-21) },
    videoUrl: "https://example.com/profile-link.mp4", hasVideo: true, resumeAttachmentId: "FILE-1", history: timeline(["Application received", "Applied."]),
    notes: [{ id: "NOTE-1", text: "Strong portfolio.", author: "Asha Admin", date: at(-50) }], projectIds: [], source: "Website",
    // The rest of what today's code stores on an application (app/command-dispatcher.ts:908-923, and the modules that add to it later).
    workMode: "remote", duration: "2 months", initials: name.split(" ").map(part => part[0]).join(""), avatarColor: "#d9e5fb", statusChangedOn: at(-45), score: 4, scoreCount: 1, reviewReminderSentOn: at(-55),
    possibleDuplicates: [], inviteId: "INV-1", claimHash: "claim-hash-canary", claimExpiresAt: at(5), communicationFence: 2,
    assignedTo: "ACC-admin", assignedToName: "Asha Admin", assignedOn: at(-40), bookmarked: true, bookmarkedBy: "ACC-admin", bookmarkedByName: "Asha Admin", bookmarkedOn: at(-40),
    accountId: "ACC-intern", aiScore: 8.2, aiRecommendation: "Strongly recommended", aiReviewStatus: "done", aiReviewedOn: at(-59), ...extra,
  });
  const policy = { profile: "standard", version: "2026.1", digest: "digest-1" };
  const receipt = { applicationId: NIKHIL, offerId: "OFFER-nikhil", version: 1, actorId: "ACC-intern", method: "portal", acceptedAt: at(-20), typedName: "Nikhil Typed Rao", policyVersion: "2026.1", policyIds: ["conduct"], digest: "digest-1", acknowledgement: "I agree.", ip: "203.0.113.5", userAgent: "Example Browser" };
  const terms = { startOn: "2020-01-06", endOn: "2099-12-31", durationLabel: "2 months", workMode: "remote", schedule: "Full-time", stipend: 10000, stipendPeriod: "month", program: "Software Engineer Intern", sentOn: at(-25), issueDate: "2026-11-01" };
  const offer = (id: string, name: string, status: string, extra: Record<string, any> = {}) => ({ _id: `OFFER-${name.split(" ")[0]!.toLowerCase()}`, applicationId: id, ...terms, name, email: `${name.split(" ")[0]!.toLowerCase()}@example.com`, status, currentVersion: 1, ...extra });
  const enrolledInPerson = { ...terms, name: "Nikhil Rao", email: "nikhil@example.com", college: "Example College", route: "direct", status: "Accepted", decision: "Accepted", decidedOn: at(-25), expiresOn: null, message: "Welcome.", reason: "",
    createdBy: "ACC-admin", acceptedBy: "ACC-admin", acceptedByName: "Asha Admin", agreementNote: "Agreed on a call on Monday.", policy, policyAcceptance: receipt };
  const documents = { "id-proof": { attachmentId: "FILE-3", name: "id-proof.pdf", status: "Changes requested", note: "Blurry scan, upload it again.", reviewedOn: at(-2), uploadedOn: at(-3) } };
  const intern = (id: string, application: string, extra: Record<string, any> = {}) => ({ _id: id, applicationId: application, batch: "Batch 1", joinedOn: "2026-11-01", startOn: "2020-01-06", endOn: "2099-12-31", status: "Active", projectIds: [], revision: 1, mentorId: "ACC-mentor", mentorName: "Mohan Mentor", ...extra });
  const deliverables = [{ id: "repo", label: "Repository", type: "link" }], criteria = [{ id: "quality", label: "Quality" }];
  const meetingPolicy = { graceMinutes: 5, minPercent: 80, minMinutes: 0, required: true };
  const series = { zoomMeetingId: "99999999999", hostEmail: "host@example.com", startTime: "10:00", durationMinutes: 30, timezone: "Asia/Kolkata", days: ["mon", "tue", "wed", "thu", "fri"], policy: meetingPolicy, active: true, createdAt: at(-40), updatedAt: at(-40), updatedBy: "Asha Admin" };
  const session = (id: string, seriesId: string) => ({ _id: id, seriesId, date: "2026-12-01", title: "Standup", zoomMeetingId: series.zoomMeetingId, timezone: "Asia/Kolkata", startTime: "10:00", durationMinutes: 30, scheduledStartAt: "2026-12-01T04:30:00.000Z", scheduledEndAt: "2026-12-01T05:00:00.000Z",
    policy: meetingPolicy, scheduled: true, status: "Ended", cancel: null, actualStartAt: "2026-12-01T04:30:00.000Z", actualEndAt: "2026-12-01T05:00:00.000Z", syncStatus: "Completed", syncAttempts: 1, finalizedAt: "2026-12-01T06:00:00.000Z", counts: null, unresolvedCount: 1,
    syncMessage: zoomSaid("Getting the participant report", `Meeting does not exist: ${series.zoomMeetingId}.`), syncLog: [{ at: "2026-12-01T05:30:00.000Z", manual: false, ok: false, message: zoomSaid("Getting the participant report", `Meeting does not exist: ${series.zoomMeetingId}.`) }, { at: "2026-12-01T06:00:00.000Z", manual: false, ok: true, connections: 2, message: "Synced 2 connections from Zoom." }] });
  const excused = { status: "Excused", reason: "Was sitting an exam.", by: "Asha Admin", byId: "ACC-admin", at: at(-3) };
  const attendance = (sessionId: string, seriesId: string) => ({ _id: `ATRC-${sessionId}-${MEERA}`, sessionId, seriesId, date: "2026-12-01", applicationId: MEERA, member: { name: "Meera Nair", email: "meera@example.com", batch: "Batch 1", scheduleId: "full_time" }, expected: true, required: true,
    metrics: { firstJoinAt: null, lastLeaveAt: null, connectedSeconds: 0, creditedSeconds: 0, percent: 0, lateSeconds: 0, connections: 0 }, calculatedStatus: "Absent", effectiveStatus: "Excused",
    override: excused, corrections: [{ at: excused.at, by: excused.by, from: "Absent", to: "Excused", override: "Excused", reason: excused.reason }], flags: [], matchedBy: [] });
  const connection = (id: string, name: string, email: string) => ({ _id: id, sessionId: SESSION, source: "report", instanceUuid: "uuid-1", connectionKey: id, name, email, registrantId: "", participantUserId: "", joinedAt: "2026-12-01T04:31:00.000Z", leftAt: "2026-12-01T04:50:00.000Z", waitingRoom: false });

  seed("settings", [
    { _id: "program", defaultBatch: "Batch 1", programEnabled: true, onboardingLeadDays: 3, duration: "2 months", onboardingDocuments: [{ id: "id-proof", label: "ID proof", required: true }] },
    { _id: "warnings", mode: "preview", lastRun: { day: "2026-12-01", at: "2026-12-01T05:00:00.000Z", mode: "preview", checked: 4, due: 1, warned: 0, paused: 0, recommended: 0, failed: 0 } },
    { _id: "standups", hostEmail: "host@example.com" },
  ]);
  seed("accounts", [{ _id: "ACC-admin", role: "company", staffRole: "admin", sessionVersion: 1, email: "admin@example.com", name: "Asha Admin" }]);
  const content = { name: "Software Engineer Intern", summary: "Build the portal.", coverImageId: mediaId(1), gallery: [{ mediaId: mediaId(2), alt: "The team at work", caption: "" }], seo: { title: "", description: "", keywords: [], ogImageId: mediaId(3), applicantCountries: ["India"] } };
  seed("programs", [{ _id: "software-engineer", name: "Software Engineer Intern", status: "published", enabled: true, fee: 0, stipend: 10000, order: 0, version: 1 }]);
  seed("program_content", [{ _id: "software-engineer", draft: content, published: content }]);
  seed("media", [1, 2, 3].map(n => ({ _id: mediaId(n), type: "image/webp", width: 800, height: 600, alt: "An image", visibility: "private", variants: [{ width: 800, height: 600, bytes: 1000, key: `media/${n}` }] })));
  seed("applications", [
    person(MEERA, "Meera Nair", "Joined"), person(KABIR, "Kabir Sethi", "Selected"),
    // Interview times are read from the timeline, so those details must stay; why one was cancelled is what staff typed.
    person(LINA, "Lina Verma", "Applied", { history: timeline(["Application received", "Applied."], ["Interview scheduled", "Interview scheduled for 2099-01-05T04:30:00.000Z."], ["Interview cancelled", "Interview cancelled: Panel was unavailable."], ["Interview rescheduled", "Interview scheduled for 2099-01-06T04:30:00.000Z."]) }),
    person(OMAR, "Omar Khan", "Selected", { history: timeline(["Application received", "Applied."], ["Selected for an instant offer", "Application moved to Selected."], ["Instant offer sent", "2 months: 2099-01-05 to 2099-03-04. Reason: Fast-tracked after the referral."]) }),
    person(TARA, "Tara Bose", "Selected"), person(DEV, "Dev Malik", "Selected"),
    // Every timeline entry that carries what a staff member typed, as modules/lifecycle/offer-schedules.ts writes them.
    person(NIKHIL, "Nikhil Rao", "Joined", { history: timeline(
      ["Application received", "Applied."], ["Offer sent", "2 months: 2020-01-06 to 2099-12-31. Reason: Longer because of a late start."],
      ["Offer schedule revision proposed", "2 months: 2020-02-03 to 2099-12-31. Reason: New dates."], ["Offer revision withdrawn", "Sent in error."],
      ["Internship offer accepted in person", enrolledInPerson.agreementNote], ["Joined directly", "2 months: 2020-01-06 to 2099-12-31. Upload your onboarding documents in the portal."],
    ) }),
    person(HARI, "Hari Menon", "Joined"),
    person(WREN, "Wren Dsouza", "Withdrawn", { withdrawnOn: at(-10), withdrawalReason: "Took another offer." }),
    // A test applicant has no resume, stored as null (scripts/seed-test-accounts.ts:116).
    person(TESTER, "Test Person", "Applied", { test: true, testSubmittedBy: "ACC-admin", resumeAttachmentId: null }),
  ]);
  seed("files", [{ _id: "FILE-1", kind: "resume", status: "ready", applicationId: MEERA, name: "meera-resume.pdf", type: "application/pdf", size: 12345, createdAt: new Date(now - 60 * 86_400_000) }]);
  seed("ai_reviews", [{ _id: MEERA, fileId: "FILE-1", status: "done", attempts: 1, queuedAt: new Date(now), completedAt: new Date(now), outcome: { status: "done", recommendation: "Strongly recommended", score: 8.2, reason: "",
    extraction: { method: "text", pages: 1, characters: 2000, warnings: [] }, model: "model", promptVersion: "v1",
    // The resume names someone else, so the review's own two sentences about that are among the concerns (modules/ai-review/review.ts:168, :170).
    result: { candidate: { name: "Zara Other", email: "zara.other@example.com", phone: "+91 90000 00000", location: "Pune" }, education: [], experience: [], projects: [], skills: ["React"], links: ["https://wa.me/919000000000"], language: "English", scores: {}, score: 8.2, summary: "Solid.", strengths: [],
      concerns: ["No internships yet.", "The name on the resume (Zara Other) doesn't match the applicant (Meera Nair). Check the right file was uploaded.", "The resume email (zara.other@example.com) differs from the application email."], confidence: 0.9 } } },
    // A review that gave up, with what the AI service said (modules/ai-review/ai-review.service.ts:144).
    { _id: KABIR, fileId: "FILE-2", status: "manual", attempts: 3, queuedAt: new Date(now), completedAt: new Date(now), outcome: { status: "manual", recommendation: "Needs manual review", score: null, reason: `${failurePrefix}${AI_SERVICE_SAID}`, extraction: { method: "none", pages: 0, characters: 0, warnings: [] }, result: null, model: "", promptVersion: "v1" } }]);
  seed("email_log", [{ _id: "MAIL-1", applicationId: MEERA, to: "meera@example.com", label: "Application received", kind: "Application received", source: "outbox", status: "sent", at: new Date(now) }]);
  seed("reviews", [{ _id: "REV-1", applicationId: MEERA, reviewerId: "ACC-admin", reviewerName: "Asha Admin", scores: { skills: 4 }, comment: "Good communicator.", total: 4, updatedOn: at(-30) }]);
  seed("offers", [
    { _id: "OFFER-nikhil", applicationId: NIKHIL, ...enrolledInPerson, currentVersion: 1, latestVersion: 2, revision: 2, pendingRevision: { ...terms, version: 2, status: "Sent", expiresOn: at(5), reason: "New dates.", createdBy: "ACC-admin", policy } },
    offer(MEERA, "Meera Nair", "Accepted", { decidedOn: at(-25) }), offer(HARI, "Hari Menon", "Accepted", { decidedOn: at(-25) }),
    offer(KABIR, "Kabir Sethi", "Accepted", { startOn: "2099-01-05", decidedOn: at(-2) }), offer(DEV, "Dev Malik", "Accepted", { startOn: "2099-01-05", decidedOn: at(-2) }),
    offer(OMAR, "Omar Khan", "Sent", { startOn: "2099-01-05", expiresOn: at(5) }), offer(TARA, "Tara Bose", "Sent", { startOn: "2099-01-05", expiresOn: at(-5) }),
    offer(TESTER, "Test Person", "Sent", { startOn: "2099-01-05", expiresOn: at(5) }),
  ]);
  seed("offer_versions", [{ _id: `${NIKHIL}:v1`, applicationId: NIKHIL, version: 1, ...enrolledInPerson }]);
  seed("onboarding", [
    { _id: "ONB-kabir", applicationId: KABIR, status: "Submitted", phone: "+91 90000 00002", college: "Example College", location: "Delhi", skills: [], resumeAttachmentId: "FILE-2", acknowledged: true, submittedOn: at(-1), documents },
    { _id: "ONB-nikhil", applicationId: NIKHIL, status: "Approved", phone: "+91 90000 00007", college: "Example College", location: "Kochi", skills: [], resumeAttachmentId: "FILE-4", acknowledged: true, approvedOn: at(-20), documents },
  ]);
  seed("interns", [
    intern("INT-meera", MEERA, { standing: { level: 1, lastWarningAt: at(-12) } }), intern("INT-hari", HARI),
    intern("INT-nikhil", NIKHIL, { status: "Paused", standing: { level: 3, pausedAt: at(-4), pausedReason: "Did not reply for two weeks.", pausedBy: { id: "ACC-admin", name: "Asha Admin" }, excusedUntil: "2099-01-01", excusedReason: "Family emergency." } }),
  ]);
  seed("warnings", [
    { _id: "WRN-1", applicationId: NIKHIL, internId: "INT-nikhil", kind: "pause", source: "manual", note: "Did not reply for two weeks.", reasons: [{ code: "manual", label: "Paused by the internship team", detail: "Did not reply for two weeks." }], issuedAt: at(-4), day: "2026-12-01", issuedBy: { id: "ACC-admin", name: "Asha Admin" }, status: "active" },
    { _id: "WRN-2", applicationId: NIKHIL, internId: "INT-nikhil", kind: "warning", level: 1, source: "automatic", reasons: [{ code: "inactive", label: "No recent work", detail: "No work for 4 working days." }], issuedAt: at(-9), day: "2026-11-26", issuedBy: null, status: "withdrawn", withdrawnAt: at(-8), withdrawnBy: { id: "ACC-admin", name: "Asha Admin" }, withdrawReason: "Issued by mistake." },
  ]);
  seed("worklogs", [{ _id: `WLG-${MEERA}-2026-12-01`, applicationId: MEERA, day: "2026-12-01", summary: "Worked on the list page.", link: "", hours: 4, taskId: null, taskTitle: "", createdAt: at(-3), updatedAt: at(-3) }]);
  // This week and the weeks either side, so there is a current check-in even if the week turns while the test runs.
  seed("checkins", [-7, 0, 7].map(days => ({ _id: `CHK-${days}`, applicationId: MEERA, week: isoWeek(new Date(now + days * 86_400_000)), done: "Built the list page.", blockers: "", mood: 4, submittedOn: at(days), reply: "Nice work.", repliedBy: "ACC-admin", repliedByName: "Asha Admin", repliedOn: at(days) })));
  seed("teams", [{ _id: "TEAM-1", name: "Team Kite", nameKey: "team kite", batch: "Batch 1", program: "Software Engineer Intern", members: [MEERA], projectIds: ["PRJ-1"], leadId: MEERA, status: "Active", createdOn: at(-20), createdBy: "ACC-admin", mentorId: "ACC-admin", mentorName: "Asha Admin", revision: 1 }]);
  seed("team_memberships", [{ _id: MEERA, teamId: "TEAM-1" }]);
  seed("projects", [{ _id: "PRJ-1", name: "Portal polish", description: "Tidy the portal.", team: [MEERA], teamIds: ["TEAM-1"], dueOn: "2099-01-01", createdOn: "2026-11-01", progress: 10, status: "In progress", program: "Software Engineer Intern", programId: "software-engineer", handIn: "tasks",
    links: [{ id: "LNK-1", kind: "repository", label: "Repository", url: "https://github.com/example/portal", note: "", visibleToInterns: true, access: { [MEERA]: { status: "granted", updatedOn: at(-5), updatedBy: "ACC-admin" } }, overrides: { [MEERA]: { role: "write", updatedOn: at(-5), updatedBy: "ACC-admin" } }, createdOn: at(-20) }, STAFF_ONLY_LINK] }]);
  seed("tasks", [{ _id: "TASK-1", projectId: "PRJ-1", applicationId: MEERA, title: "Fix the header", description: "Make it sticky.", dueOn: "2099-01-01", required: true, links: [SHARED_LINK, STAFF_ONLY_LINK], status: "Todo", createdOn: at(-10), submissionVersion: 0, teamId: "TEAM-1", teamTaskId: "TEAMTASK-1" }]);
  seed("public_assignments", [{ _id: "PA-1", title: "Build a small site", brief: "Build it.", programIds: ["software-engineer"], autoSend: true, archived: false, timer: { mode: "sent", hours: 24 }, deliverables, criteria, checklist: [], version: 1, createdAt: new Date(now), updatedAt: new Date(now), updatedByName: "Asha Admin" }]);
  seed("applicant_assignments", [{ _id: "PAS-1", assignmentId: "PA-1", revision: 1, applicationId: LINA, programId: "software-engineer", program: "Software Engineer Intern", name: "Lina Verma", email: "lina@example.com", test: false,
    title: "Build a small site", brief: "Build it.", deliverables, criteria, checklist: [], timer: { mode: "sent", hours: 24 }, sentAt: at(-6), sentBy: "ACC-admin", tokenHashes: ["token-hash"], dueAt: at(-5),
    submission: { repo: "https://github.com/example/site", notes: "Done.", submittedAt: at(-5.5), late: false, version: 1 },
    review: { scores: { quality: 4 }, total: 4, max: 5, notes: "Clean code, thin tests.", decision: "Qualified", reviewerId: "ACC-admin", reviewerName: "Asha Admin", reviewedAt: at(-4) }, aiScore: 7, aiReadiness: "Ready", aiReviewStatus: "done", aiReviewedOn: at(-5) }]);
  seed("assignment_ai_reviews", [{ _id: "PAS-1", assignmentId: "PA-1", applicationId: LINA, version: 1, status: "done", attempts: 1, queuedAt: new Date(now), completedAt: new Date(now), outcome: { status: "done", readiness: "Ready", score: 7, reason: "",
    result: { summary: "Works.", strengths: ["Clear README."], concerns: ["80% of the source files are identical to Omar Khan's hand-in. Check for copied work.", "No tests."] }, suggestions: { quality: 4 },
    facts: { repo: { ok: true, url: "https://github.com/example/site" }, site: null, video: false, notChecked: [] }, fingerprints: ["a"], copyOf: { applicationId: OMAR, name: "Omar Khan", percent: 80 }, model: "model", promptVersion: "v1" } },
    // One that gave up (the reason is kept twice, modules/ai-review/assignment-ai.service.ts:94) and one waiting for another try (:137).
    { _id: "PAS-2", assignmentId: "PA-1", applicationId: OMAR, version: 1, status: "manual", attempts: 3, queuedAt: new Date(now), completedAt: new Date(now), outcome: { status: "manual", readiness: "Needs manual review", score: null, reason: `${failurePrefix}${AI_SERVICE_SAID}`, result: null, suggestions: {},
      facts: { repo: { ok: false, reason: `${failurePrefix}${AI_SERVICE_SAID}` }, site: null, video: false, notChecked: [] }, fingerprints: [], model: "", promptVersion: "v1" } },
    { _id: "PAS-3", assignmentId: "PA-1", applicationId: TARA, version: 1, status: "queued", attempts: 1, error: AI_SERVICE_SAID, queuedAt: new Date(now), nextAttemptAt: new Date(now + 60_000), leaseUntil: null }]);
  seed("handbooks", [{ _id: "HBK-1", title: "Intern handbook", summary: "", audience: { batches: [], schedules: [], programIds: [] }, requireAck: true, lockWork: true, status: "Published", version: 1, requiredVersion: 1, publishedAt: at(-30), createdAt: at(-31), updatedAt: at(-30), updatedBy: "Asha Admin", draftBody: "Welcome.", draftDirty: false }]);
  seed("handbook_versions", [{ _id: "HBV-HBK-1-1", handbookId: "HBK-1", version: 1, title: "Intern handbook", body: "Welcome.", changeNote: "", important: true, publishedAt: at(-30), publishedByName: "Asha Admin" }]);
  seed("handbook_progress", [{ _id: `HBP-HBK-1-${MEERA}`, handbookId: "HBK-1", applicationId: MEERA, openedAt: at(-29), readVersion: 1, readAt: at(-29) }]);
  seed("handbook_acknowledgements", [{ _id: `HBA-HBK-1-1-${MEERA}`, handbookId: "HBK-1", version: 1, applicationId: MEERA, title: "Intern handbook", name: "Meera Typed Nair", accountName: "Meera Nair", email: "meera@example.com", acknowledgedAt: at(-29) }]);
  seed("resources", [{ _id: "RES-1", title: "Docs", url: "https://example.com/docs", type: "doc", minutes: 10, programIds: [], order: 1 }]);
  seed("message_templates", [{ _id: "TPL-1", name: "Hello", subject: "Hi", body: "Hi {firstName}", updatedOn: at(-1) }]);
  seed("certificates", [{ _id: "CERT-1", certificateNumber: CERTIFICATE, internId: "INT-old", applicationId: MEERA, recipient: "Meera Nair", program: "Software Engineer Intern", programId: "software-engineer", issuedOn: "2026-12-01", status: "Issued" }]);
  // The team's standup failed at every step, and each failure is kept as Zoom worded it.
  seed("attendance_series", [{ _id: "ATS-1", title: "Batch 1 standup", eligibility: { batches: [], schedules: [] }, ...series }, { _id: "ATS-TEAM-1", teamId: "TEAM-1", title: "Team Kite standup", managed: true, audience: "real", ...series, zoomMeetingId: "88888888888",
    registrationError: zoomSaid("Registering the team", "Meeting does not exist: 88888888888."), closeError: zoomSaid("Closing the Zoom meeting", "Meeting 88888888888 is not found or has expired."),
    mentorLink: { registrantId: null, joinUrl: null, error: zoomSaid("Making the mentor's link", "User does not exist: host@example.com.") } }]);
  seed("standup_plans", [{ _id: "TEAM-1", status: "failed", error: zoomSaid("Creating the Zoom meeting", "User does not exist: host@example.com."), days: ["mon", "wed"], startTime: "11:00", durationMinutes: 30, title: "Team Kite standup", revision: 2, attempts: 1 }]);
  seed("attendance_sessions", [session(SESSION, "ATS-1"), session(TEAM_SESSION, "ATS-TEAM-1")]);
  seed("attendance_records", [attendance(SESSION, "ATS-1"), attendance(TEAM_SESSION, "ATS-TEAM-1")]);
  // One caller nobody could place, and one an admin marked as a guest.
  seed("attendance_intervals", [connection("IVL-1", "Unknown Caller", "stranger@example.com"), connection("IVL-2", "Visiting Guest", "guest@example.com")]);
  seed("attendance_resolutions", [{ _id: `${SESSION}:email:guest@example.com`, sessionId: SESSION, groupKey: "email:guest@example.com", applicationId: null, guest: true, reason: "A visitor.", by: "Asha Admin", at: at(-3) }]);
  seed("attendance_registrations", [
    { _id: `ATR-ATS-1-${MEERA}`, seriesId: "ATS-1", applicationId: MEERA, status: "Registered", email: "meera.zoom@example.com", registrantId: "registrant-1" },
    { _id: `ATR-ATS-TEAM-1-${MEERA}`, seriesId: "ATS-TEAM-1", applicationId: MEERA, status: "Failed", lastError: zoomSaid("Registering Meera Nair", "Meeting does not exist: 88888888888.") },
  ]);
  seed("zoom_webhook_events", [{ _id: "ZWE-1", event: "meeting.started", meetingId: series.zoomMeetingId, status: "applied", receivedAt: new Date(now) }]);

  // Every outside service is switched off, whatever the shell's environment holds.
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null, zoom: { client: null, webhookSecret: null, linkKey: null }, assistantModel: null, assistantSpeech: null });
  // Every row of every collection. One that is merely opened by a read holds nothing, and is left out.
  const dump = () => JSON.stringify([...used].sort().map(name => [name, store.collection(name).rows]).filter(([, rows]) => rows.length));
  return { domain, dump, queries };
}

/** The record each method is asked about, where it needs one to answer. */
const SUBJECT: Record<string, Record<string, unknown>> = {
  "program.get": { id: "software-engineer" },
  "application.get": { id: MEERA }, "application.emails": { applicationId: MEERA }, "application.resume": { applicationId: MEERA }, "application.aiReview": { applicationId: MEERA },
  "review.list": { applicationId: MEERA }, "application.workflow": { applicationId: NIKHIL }, "offer.versions": { applicationId: NIKHIL },
  "handbook.get": { id: "HBK-1" }, "handbook.tracking": { id: "HBK-1" },
  "publicAssignment.forApplication": { applicationId: LINA }, "publicAssignment.aiReview": { id: "PAS-1" },
  "certificate.verify": { number: CERTIFICATE },
  "worklog.list": { applicationId: MEERA }, "checkin.list": { applicationId: MEERA }, "warnings.history": { applicationId: NIKHIL },
  "project.plan.get": { projectId: "PRJ-1" },
  "team.get": { id: "TEAM-1" }, "team.tasks": { id: "TEAM-1" },
  "attendance.session": { sessionId: SESSION }, "attendance.sessions": { id: "ATS-1" }, "attendance.report": { from: "2026-11-25", to: "2026-12-05" },
  "attendance.standup.get": { teamId: "TEAM-1" }, "attendance.standup.session": { teamId: "TEAM-1", sessionId: TEAM_SESSION },
};
/** More records to ask about, where the first cannot show every listed field. */
const ALSO_ASK: Record<string, Record<string, unknown>[]> = {
  "application.get": [{ id: TESTER }, { id: NIKHIL }, { id: LINA }, { id: WREN }],
  // A review that gave up, and a hand-in still waiting for another try.
  "application.aiReview": [{ applicationId: KABIR }], "publicAssignment.aiReview": [{ id: "PAS-2" }, { id: "PAS-3" }],
};
const FILTER_IDS: Record<string, string> = { programId: "software-engineer", projectId: "PRJ-1", assignmentId: "PA-1", applicationId: MEERA, availableFor: MEERA, teamId: "TEAM-1", seriesId: "ATS-1", taskId: "TASK-1", id: "PRJ-1" };

/** A value the staff API would let through for this param. */
function sample(name: string, spec: ParamSpec): unknown {
  if (spec.type === "id") return FILTER_IDS[name] ?? "missing";
  if (spec.type === "text") return "a";
  if (spec.type === "enum") return spec.values[0];
  if (spec.type === "enumList") return [spec.values[0]];
  if (spec.type === "int") return Math.max(spec.min, 1);
  if (spec.type === "bool") return true;
  return spec.type === "day" ? "2026-12-01" : "2026-12-01T00:00:00.000Z";
}

type Ran = { outcomes: string[]; read: Set<string>; plain: unknown; inTestMode: unknown; answers: unknown[] };
/**
 * Runs every method as the staff API would: with only its required record, with testMode set, with
 * every listed param at once, and with each listed param on its own (some handlers skip a param
 * when another is present).
 */
async function runEveryMethod() {
  const { domain, dump } = world();
  const before = dump(), ran = new Map<string, Ran>();
  for (const [method, rule] of rules) {
    const subject = SUBJECT[method] || {}, read = new Set<string>(), outcomes: string[] = [], answers: unknown[] = [];
    const watched = (params: Record<string, unknown>) => new Proxy({ ...params }, { get(target, name, receiver) { if (typeof name === "string") read.add(name); return Reflect.get(target, name, receiver); } });
    const call = async (params: Record<string, unknown>) => {
      try {
        // As it would travel: dates as text, undefined fields gone.
        const answer: unknown = JSON.parse(JSON.stringify(await domain.execute(method, watched(params), admin, "")) ?? "null");
        outcomes.push("ok"); answers.push(answer);
        return answer;
      } catch (error) { outcomes.push(String((error as { code?: unknown })?.code ?? error)); return undefined; }
    };
    const everyParam = Object.fromEntries(Object.entries(rule.params).map(([name, spec]) => [name, subject[name] ?? sample(name, spec)]));
    const plain = await call(subject), inTestMode = await call({ ...subject, testMode: true });
    await call(everyParam);
    for (const name of Object.keys(rule.params)) if (!(name in subject)) await call({ ...subject, [name]: everyParam[name] });
    for (const other of ALSO_ASK[method] || []) await call(other);
    ran.set(method, { outcomes: [...new Set(outcomes)].sort(), read, plain, inTestMode, answers });
  }
  return { ran, unchanged: dump() === before };
}
let everyRun: ReturnType<typeof runEveryMethod> | null = null;
const ranAll = () => (everyRun ??= runEveryMethod());

test("every listed method answers an admin, and reading changes nothing in any collection", async () => {
  const { ran, unchanged } = await ranAll();
  for (const method of methods) {
    // The stand-in has no aggregations, so the one read that opens a project through one finds nothing.
    expect(`${method}: ${ran.get(method)!.outcomes.join(" ")}`).toBe(`${method}: ${method === "project.plan.get" ? "NOT_FOUND" : "ok"}`);
  }
  expect(unchanged).toBe(true);
});

/**
 * Names a handler looks at that the staff API never passes on. If this test fails because a handler
 * started reading a new name, read what it does with it before deciding whether to list it.
 */
const ALSO_READS: Record<string, string> = {
  // Read for every program method before the method is told apart; the list never uses it.
  "program.list": "id",
  // The query service works out "one record's page" from these three for all of its lists
  // (query.service.ts:95). Where a list does not filter by one, it is not a param here.
  "intern.list": "applicationId id taskId testMode",
  "certificate.list": "applicationId id taskId testMode",
  "task.list": "batch id schedule taskId testMode",
  "submission.list": "batch id schedule testMode",
  "project.list": "schedule taskId testMode",
  // Worked out for every staff method of the module, and not used by this one.
  "publicAssignment.forApplication": "testMode",
};

test("each handler reads every listed param, and no other name that is not pinned", async () => {
  const { ran } = await ranAll();
  for (const [method, rule] of rules) {
    const { read } = ran.get(method)!;
    const unread = names(rule).filter(name => !read.has(name)).sort();
    expect(`${method} never reads: ${unread.join(" ")}`).toBe(`${method} never reads: `);
    const others = [...read].filter(name => !(name in rule.params)).sort();
    // A method marked "force" must look at testMode, and one that is not must not rely on it.
    expect(`${method} also reads: ${others.join(" ")}`).toBe(`${method} also reads: ${ALSO_READS[method] ?? (rule.test.kind === "force" ? "testMode" : "")}`);
  }
});

test("the longest text the staff API accepts never reaches the database as a broken pattern", async () => {
  // A search is escaped and cut by its handler. Where the cut comes after the escaping, a pattern
  // character at the very end leaves half an escape, and the stand-in refuses such a pattern as the database does.
  const { domain } = world();
  const characters = [".", "*", "+", "?", "^", "$", "{", "}", "(", ")", "|", "[", "]", "\\"], broken: string[] = [];
  let asked = 0;
  for (const [method, rule] of rules) {
    for (const [name, spec] of Object.entries(rule.params)) {
      if (spec.type !== "text") continue;
      const longest = characters.flatMap(character => [`${"a".repeat(spec.max - 1)}${character}`, `${"a".repeat(spec.max - 2)}${character}${character}`, character.repeat(spec.max)]);
      for (const value of longest) {
        asked++;
        const outcome = await domain.execute(method, { ...(SUBJECT[method] || {}), [name]: value }, admin, "").then(() => "ok", error => String((error as { code?: unknown })?.code ?? error));
        if (outcome !== "ok") broken.push(`${method} ${name} ending in ${JSON.stringify(value.slice(-2))}: ${outcome}`);
      }
    }
  }
  expect(broken).toEqual([]);
  expect(asked).toBeGreaterThan(1000);
  // The check means something: one character more than the staff API lets through does break these searches.
  for (const [method, name] of [["application.list", "search"], ["application.list", "query"], ["team.list", "search"], ["team.unassigned", "search"]] as const) {
    const max = (STAFF_API_READS[method]!.params[name] as { max: number }).max;
    expect(max).toBe(60);
    const outcome = await domain.execute(method, { [name]: `${"a".repeat(119)}.` }, admin, "").then(() => "ok", error => String(error));
    expect(`${method} ${name}: ${outcome}`).toMatch(/Invalid regular expression/);
  }
});

// How each "force" method is shown to follow the mode. A new one has to be added to one of these.
const SHOWN_BY_PEOPLE = ["application.list", "application.unprocessed", "offer.list", "offer.extendable", "offer.expiredNotices", "onboarding.pending", "onboarding.reviewQueue", "handbook.tracking", "publicAssignment.submissions", "warnings.overview", "assignment.suggest", "team.list", "team.unassigned"];
const SHOWN_BY_NUMBERS = ["program.batches", "handbook.list", "publicAssignment.list", "attendance.setup", "attendance.report"];
const SHOWN_BY_QUERY = ["intern.list", "certificate.list", "task.list", "submission.list", "project.list", "insights.staff", "team.batches"];

test("a force method leaves real people out when testMode is set, and test accounts out when it is not", async () => {
  const { ran } = await ranAll();
  expect([...SHOWN_BY_PEOPLE, ...SHOWN_BY_NUMBERS, ...SHOWN_BY_QUERY].sort()).toEqual(methods.filter(method => STAFF_API_READS[method]!.test.kind === "force").sort());
  const holds = (answer: unknown, ids: string[]) => { const text = JSON.stringify(answer ?? null); return ids.filter(id => text.includes(id)); };
  for (const [method, rule] of rules) {
    if (rule.test.kind !== "force") continue;
    const { plain, inTestMode } = ran.get(method)!;
    expect(`${method} in Test mode: ${holds(inTestMode, REAL_PEOPLE).join(" ")}`).toBe(`${method} in Test mode: `);
    expect(`${method}: ${holds(plain, [TESTER]).join(" ")}`).toBe(`${method}: `);
  }
  // The check above means something: the same reads do hold people, each in their own mode.
  for (const method of ["application.list", "application.unprocessed", "offer.list", "offer.extendable"]) {
    expect(holds(ran.get(method)!.plain, REAL_PEOPLE).length).toBeGreaterThan(0);
    expect(holds(ran.get(method)!.inTestMode, [TESTER])).toEqual([TESTER]);
  }
  for (const method of SHOWN_BY_PEOPLE) expect(`${method}: ${holds(ran.get(method)!.plain, REAL_PEOPLE).length > 0}`).toBe(`${method}: true`);
  // The force methods that answer with numbers, not people: the numbers follow the mode too.
  // (Those built on aggregations are checked in the next test, in the query they send.)
  const count = (method: string, pick: (answer: any) => unknown) => [pick(ran.get(method)!.plain), pick(ran.get(method)!.inTestMode)];
  expect(count("program.batches", answer => answer.batches[0].applicants)).toEqual([REAL_PEOPLE.length, 1]);
  expect(count("handbook.list", answer => answer.items[0].audienceCount)).toEqual([5, 0]);
  expect(count("publicAssignment.list", answer => answer.items[0].counts)).toEqual([{ sent: 1, submitted: 1 }, { sent: 0, submitted: 0 }]);
  expect(count("attendance.setup", answer => [answer.series.length, answer.teams.length])).toEqual([[2, 1], [0, 0]]);
  expect(count("attendance.report", answer => answer.total.required)).toEqual([2, 0]);
  // A read that opens one record ignores testMode, which is why the staff API checks the record first.
  expect(holds(ran.get("application.get")!.inTestMode, [MEERA])).toEqual([MEERA]);
  expect(holds(ran.get("publicAssignment.forApplication")!.inTestMode, [LINA])).toEqual([LINA]);
  expect(holds(ran.get("team.get")!.inTestMode, [MEERA])).toEqual([MEERA]);
  expect(holds(ran.get("attendance.session")!.inTestMode, [MEERA])).toEqual([MEERA]);
});

/** Listed params that take the real/test filter off a list (query.service.ts:95), so the staff API must check them first. */
const TAKES_FILTER_OFF: Record<string, string[]> = { "intern.list": [], "certificate.list": [], "task.list": ["applicationId"], "submission.list": ["applicationId", "taskId"], "project.list": ["applicationId", "id"] };
/** The names the staff API never passes on because they take the filter off and filter nothing. */
const NEVER_PASSED: [string, string][] = [["task.list", "id"], ["task.list", "taskId"], ["submission.list", "id"], ["project.list", "taskId"]];

test("the lists built on aggregations filter by mode inside the query, and only a record's id takes that off", async () => {
  const { domain, queries } = world();
  /** The first stage of the query one call sends to a collection. */
  const firstStage = async (method: string, params: Record<string, unknown>, collection: string) => {
    queries.length = 0;
    await domain.execute(method, { ...params }, admin, "").catch(() => undefined);
    return JSON.stringify(queries.find(query => query.collection === `test_${collection}`)?.pipeline[0] ?? null);
  };
  const realOnly = `"$nin":["${TESTER}"]`, testOnly = `"$in":["${TESTER}"]`;
  const own = { "intern.list": "interns", "certificate.list": "certificates", "task.list": "tasks", "submission.list": "submissions", "project.list": "projects" };
  expect([...Object.keys(own), "insights.staff", "team.batches"].sort()).toEqual([...SHOWN_BY_QUERY].sort());
  for (const [method, collection] of Object.entries(own)) {
    const rule = STAFF_API_READS[method]!, off = TAKES_FILTER_OFF[method]!;
    expect(await firstStage(method, {}, collection)).toContain(realOnly);
    expect(await firstStage(method, { testMode: true }, collection)).toContain(testOnly);
    for (const [name, spec] of Object.entries(rule.params)) {
      const stage = await firstStage(method, { testMode: true, [name]: sample(name, spec) }, collection);
      expect(`${method} ${name}: ${stage.includes(testOnly) ? "filtered" : "not filtered"}`).toBe(`${method} ${name}: ${off.includes(name) ? "not filtered" : "filtered"}`);
      // Every param that takes the filter off has a check a Test-mode key must pass first.
      if (off.includes(name)) expect(rule.testParams?.[name]).toBeDefined();
    }
  }
  for (const [method, name] of NEVER_PASSED) {
    const stage = await firstStage(method, { testMode: true, [name]: "anything" }, own[method as keyof typeof own]);
    // No filter by mode, and no filter by that id either: the query starts straight at the join.
    expect(`${method} ${name}: ${stage.slice(0, 11)}`).toBe(`${method} ${name}: {"$lookup":`);
    expect(names(STAFF_API_READS[method]!)).not.toContain(name);
  }
  // The two counts-only reads on aggregations.
  expect(await firstStage("insights.staff", { batch: "Batch 1" }, "applications")).toContain(`"test":{"$ne":true}`);
  expect(await firstStage("insights.staff", { batch: "Batch 1", testMode: true }, "applications")).toContain(`"test":true`);
  expect(await firstStage("team.batches", {}, "interns")).toContain(realOnly);
  expect(await firstStage("team.batches", { testMode: true }, "interns")).toContain(testOnly);
  // The counts beside each role leave test accounts out whatever the mode, which is why a Test-mode key does not get them.
  for (const method of ["program.list", "program.get"]) expect(await firstStage(method, { id: "software-engineer", testMode: true }, "applications")).toContain(`"test":{"$ne":true}`);
  // One project's plan is opened by id alone, in either mode.
  expect(await firstStage("project.plan.get", { projectId: "PRJ-1", testMode: true }, "projects")).toBe(`{"$match":{"_id":"PRJ-1"}}`);

  // What these lists return can't be seen here, but the joins that add people to each row can:
  // they carry the profile fields under the names the table takes out.
  const join = async (method: string, collection: string, as: string) => {
    queries.length = 0;
    await domain.execute(method, {}, admin, "");
    const stage = queries.find(query => query.collection === `test_${collection}`)!.pipeline.find(part => part.$lookup?.as === as)!;
    return Object.assign({}, ...stage.$lookup.pipeline.map((part: Record<string, any>) => part.$project || {})) as Record<string, unknown>;
  };
  expect(await join("intern.list", "interns", "application")).toMatchObject({ linkedin: 1, github: 1, videoUrl: 1, accountId: 1 });
  expect(await join("project.list", "projects", "members")).toMatchObject({ github: 1, githubAccount: { login: 1 }, accountId: 1 });
});

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
/** How many places a path reaches in an answer. A key that is there counts, whatever it holds. */
function reaches(value: unknown, path: string[]): number {
  if (!path.length) return 1;
  const [segment, ...rest] = path;
  // "*" also walks a map keyed by id, which is how onboarding documents are stored.
  if (segment === "*") return isObject(value) ? Object.values(value).reduce<number>((sum, item) => sum + reaches(item, rest), 0) : 0;
  if (!isObject(value) || Array.isArray(value) || !Object.hasOwn(value, segment!)) return 0;
  return reaches(value[segment!], rest);
}

/** Listed paths this test cannot find in an answer, and why. Every other path must be found. */
const NOT_SEEN: Record<string, string[]> = {
  // Built on aggregations, which the stand-in does not run: checked by reading query.service.ts.
  // (The joined profile fields are checked in the query test above; the rest are stored fields of
  // the intern and project documents, as application.workflow shows for an intern.)
  "intern.list": allPaths(STAFF_API_READS["intern.list"]!),
  "project.list": [...allPaths(STAFF_API_READS["project.list"]!), "items.*.links.*"],
  // The same; and nothing in today's code writes these two fields. They are listed in case older
  // certificates carry an account id.
  "certificate.list": allPaths(STAFF_API_READS["certificate.list"]!),
  // The same two lists: a hand-in's feedback and a task's links are stored fields of their documents
  // (modules/lifecycle/lifecycle.service.ts:1142, :1154; :1025). A test further down takes them out of rows shaped as stored.
  "submission.list": allPaths(STAFF_API_READS["submission.list"]!),
  "task.list": ["items.*.links.*"],
  // A revision that is still waiting has not been accepted, so today it carries neither of these.
  "application.workflow": ["offer.pendingRevision.acceptedBy", ...["applicationId", "offerId", "method", "policyIds", "digest", "acknowledgement"].map(name => `offer.pendingRevision.policyAcceptance.${name}`)],
  // Nothing in today's code writes internalNotes; the dispatcher only hides it from applicants
  // (command-dispatcher.ts:141), so older rows may carry it.
  "application.list": ["items.*.internalNotes"],
  "application.get": ["internalNotes"],
};

test("every listed result path is where the handler really puts that field", async () => {
  const { ran } = await ranAll();
  for (const [method, rule] of rules) {
    const { answers, plain } = ran.get(method)!;
    for (const path of allPaths(rule)) {
      const found = answers.some(answer => reaches(answer, path.split(".")) > 0);
      expect(`${method} ${path}: ${found ? "found" : "not found"}`).toBe(`${method} ${path}: ${NOT_SEEN[method]?.includes(path) ? "not found" : "found"}`);
    }
    // A value rule is only worth having where its path leads somewhere and the rule changes something there.
    for (const item of valueRules(rule)) {
      const found = answers.some(answer => reaches(answer, item.path.split(".")) > 0), applies = answers.some(answer => applyValueRules(answer, [item]) !== answer);
      expect(`${method} ${item.path}: ${found ? "found" : "not found"}, ${applies ? "applies" : "never applies"}`).toBe(`${method} ${item.path}: ${NOT_SEEN[method]?.includes(item.path) ? "not found, never applies" : "found, applies"}`);
    }
    if (rule.rows !== undefined) {
      const rows = rule.rows.split(".").reduce<unknown>((value, name) => (isObject(value) ? value[name] : undefined), plain);
      expect(`${method}: ${Array.isArray(rows) && rows.length > 0}`).toBe(`${method}: true`);
    }
  }
  // The three answers that are a plain list: their paths start with "*", or they have none.
  for (const method of ["offer.versions", "resource.list", "template.list"]) expect(Array.isArray(ran.get(method)!.plain)).toBe(true);
});

/** What a key is sent of an answer: the same removals, in the same order, as step 6 of the staff API. */
function sent(method: string, answer: unknown, { include = [] as string[], testKey = false } = {}): unknown {
  const rule = STAFF_API_READS[method]!;
  let data = applyValueRules(removePaths(removeNeverFields(answer), rule.drop), rule.dropByValue);
  if (testKey) data = removePaths(data, rule.dropForTest);
  if (!include.includes("contact")) data = removePaths(data, rule.contact);
  if (!include.includes("notes")) data = applyValueRules(removePaths(data, rule.notes), rule.notesByValue);
  return data;
}
const has = (value: unknown, needle: string) => JSON.stringify(value ?? null).includes(needle);

// The fixtures put a telling value in every field that must not leave. Each list is looked for in
// what a key would be sent by every method (as far as the stand-in can answer).
const NEVER_SENT = [
  "ACC-", "FILE-", "MED-", "/intern/media/",                       // account, file and image ids; image links
  "99999999999", "88888888888", "host@example.com",                // Zoom meeting ids and the host account
  "Typed", "203.0.113.5", "Example Browser", "token-hash",         // typed names, IP address, user agent, link token hashes
  "Unknown Caller", "stranger@", "st***@", "Visiting Guest", "guest@", "gu***@",   // people in a meeting nobody matched
  "claim-hash-canary",                                              // the hash of a link that lets someone claim an application
  "U0SLACK", "T0SLACK", "slack-now@", "slack-before@", "Slack Display Name", "Slack Old Name",   // the person's place in Slack
  "\"id\":987650001",                                                // the number of their GitHub account
  "Zara Other", "zara.other@",                                      // the name and email the AI read off a resume
  "org_VENDORCANARY", "Groq rejected", "Meeting does not exist", "User does not exist", "is not found or has expired",   // what an outside service said in an error
  "STAFF-ONLY-CANARY",                                              // the address and note of a link for staff only
];
const CONTACT = ["+91 90000", "wa.me", "Pune", "Delhi", "Kochi"];
const NOTES = [
  "Strong portfolio.", "Good communicator.", "Clean code, thin tests.", "Did not reply for two weeks.", "Family emergency.", "Was sitting an exam.", "Agreed on a call on Monday.", "Nice work.", "Issued by mistake.",
  // What staff typed into a timeline entry, and what a reviewer wrote when asking for a document again.
  "Longer because of a late start.", "Reason: New dates.", "Sent in error.", "Panel was unavailable.", "Fast-tracked after the referral.", "Blurry scan",
];

test("no never-field leaves through any method, even when contact and notes are asked for", async () => {
  const { ran } = await ranAll();
  for (const method of methods) {
    const raw = ran.get(method)!.answers, everything = raw.map(answer => sent(method, answer, { include: ["contact", "notes"] }));
    for (const value of NEVER_SENT) expect(`${method}: ${has(everything, value) ? value : ""}`).toBe(`${method}: `);
  }
  // The check means something: the handlers do return these, before anything is taken out.
  const raw = (method: string) => ran.get(method)!.answers;
  expect(has(raw("handbook.tracking"), "Meera Typed Nair")).toBe(true);
  expect(has(raw("offer.versions"), "203.0.113.5") && has(raw("offer.list"), "Nikhil Typed Rao") && has(raw("application.workflow"), "Example Browser")).toBe(true);
  expect(has(raw("attendance.session"), "email:stranger@example.com") && has(raw("attendance.session"), "Unknown Caller")).toBe(true);
  expect(has(raw("attendance.setup"), "host@example.com") && has(raw("attendance.standup.get"), "88888888888")).toBe(true);
  expect(has(raw("program.get"), "/intern/media/") && has(raw("application.resume"), "FILE-1") && has(raw("onboarding.reviewQueue"), "FILE-3")).toBe(true);
  for (const method of ["application.list", "application.get", "review.list", "team.list", "team.get", "publicAssignment.submissions", "attendance.session"]) expect(`${method}: ${has(raw(method), "ACC-")}`).toBe(`${method}: true`);
  for (const method of ["application.list", "application.get"]) expect(`${method}: ${has(raw(method), "U0SLACKNOW") && has(raw(method), "slack-before@example.com") && has(raw(method), "\"id\":987650001")}`).toBe(`${method}: true`);
  expect(has(raw("application.aiReview"), "Zara Other") && has(raw("application.aiReview"), "org_VENDORCANARY")).toBe(true);
  expect(has(raw("publicAssignment.aiReview"), "org_VENDORCANARY") && has(raw("attendance.sessions"), "Meeting does not exist")).toBe(true);
  expect(has(raw("attendance.standup.get"), "User does not exist: host@example.com") && has(raw("attendance.setup"), "User does not exist: host@example.com")).toBe(true);
});

/** The flag left behind when one of the two file ids is taken out (redact.ts). */
const FILE_FLAGS = { resumeAttachmentId: "hasResume", attachmentId: "hasAttachment" } as const;

/**
 * Goes through an answer and what is sent of it side by side, and shows `visit` each object of the
 * answer with what is left of it. A list is sent with the same items in the same order, so they
 * are matched by place.
 */
function alongside(answer: unknown, left: unknown, path: string, visit: (was: Record<string, unknown>, is: Record<string, unknown>, path: string) => void) {
  if (Array.isArray(answer)) { if (Array.isArray(left)) answer.forEach((item, index) => alongside(item, left[index], path ? `${path}.*` : "*", visit)); return; }
  if (!isObject(answer) || !isObject(left) || Array.isArray(left)) return;
  visit(answer, left, path);
  for (const [key, item] of Object.entries(answer)) if (Object.hasOwn(left, key)) alongside(item, left[key], path ? `${path}.${key}` : key, visit);
}

test("where an answer holds a resume or attachment id, what is sent says whether there is one, and a handler's own flag stays", async () => {
  const { ran } = await ranAll();
  const places: Record<string, string[]> = {};
  for (const method of methods) {
    const seen = new Set<string>();
    for (const answer of ran.get(method)!.answers) {
      for (const include of [[], ["contact", "notes"]]) {
        alongside(answer, sent(method, answer, { include }), "", (was, is, path) => {
          for (const [id, flag] of Object.entries(FILE_FLAGS)) {
            const own = Object.hasOwn(was, flag);
            // An object that held neither is given no flag.
            if (!own && !Object.hasOwn(was, id)) { expect(`${method} ${path}: ${Object.hasOwn(is, flag)}`).toBe(`${method} ${path}: false`); continue; }
            expect(Object.hasOwn(is, id)).toBe(false);
            // Every id the handlers return is text or null: nothing here merely shares the name.
            const held = was[id];
            if (Object.hasOwn(was, id)) expect(`${method} ${path}: ${held === null || typeof held === "string"}`).toBe(`${method} ${path}: true`);
            // A handler's own answer is passed on as it is. Otherwise the flag is true where the id was text that is not empty, and false where there was none.
            expect(`${method} ${path}: ${is[flag]}`).toBe(`${method} ${path}: ${own ? was[flag] : held !== null && held !== ""}`);
            seen.add(`${path ? `${path}.` : ""}${flag}${own ? " (the handler's own)" : ""}`);
          }
        });
      }
    }
    if (seen.size) places[method] = [...seen].sort();
  }
  // Every place a flag stands in what the stand-in can answer. A new one means a handler started returning an id or a flag.
  expect(places).toEqual({
    "application.list": ["items.*.hasResume"],
    "application.get": ["hasResume"],
    // The resume on the onboarding form, and each uploaded document (a map keyed by checklist id).
    "application.workflow": ["onboarding.documents.id-proof.hasAttachment", "onboarding.hasResume"],
    "onboarding.reviewQueue": ["items.*.details.hasResume", "items.*.documents.id-proof.hasAttachment"],
    // These rows hold no id: the handler works the flag out itself (modules/public-assignments/public-assignments.ts:205).
    "publicAssignment.submissions": ["items.*.hasResume (the handler's own)"],
    "publicAssignment.forApplication": ["items.*.hasResume (the handler's own)"],
  });

  // Everyone with a resume on file says so, and the test applicant, who has none, says that.
  const listed = (answer: unknown) => Object.fromEntries((sent("application.list", answer) as any).items.map((row: any) => [row.id, row.hasResume]));
  expect(listed(ran.get("application.list")!.plain)).toEqual(Object.fromEntries(REAL_PEOPLE.map(id => [id, true])));
  expect(listed(ran.get("application.list")!.inTestMode)).toEqual({ [TESTER]: false });
  const opened = (id: string) => sent("application.get", ran.get("application.get")!.answers.find((answer: any) => answer.id === id)) as any;
  expect([opened(MEERA).hasResume, opened(TESTER).hasResume]).toEqual([true, false]);
  expect((sent("application.workflow", ran.get("application.workflow")!.plain) as any).onboarding).toMatchObject({ hasResume: true, documents: { "id-proof": { name: "id-proof.pdf", status: "Changes requested", hasAttachment: true } } });
  const queued = (sent("onboarding.reviewQueue", ran.get("onboarding.reviewQueue")!.plain) as any).items[0];
  expect([queued.details.hasResume, queued.documents["id-proof"].hasAttachment]).toEqual([true, true]);
  expect((sent("publicAssignment.submissions", ran.get("publicAssignment.submissions")!.plain) as any).items[0].hasResume).toBe(true);

  // The lists built on aggregations cannot be seen here, so these are rows shaped as stored: a hand-in with and without a
  // file (modules/lifecycle/lifecycle.service.ts:1142), the latest hand-in beside a task (modules/queries/query.service.ts:210),
  // and an intern row, where the query works the flag out itself and never reads the id out (query.service.ts:17).
  expect((sent("submission.list", { items: [{ id: "SUB-1", attachmentId: "FILE-9" }, { id: "SUB-2", attachmentId: null }] }) as any).items).toEqual([{ id: "SUB-1", hasAttachment: true }, { id: "SUB-2", hasAttachment: false }]);
  expect((sent("task.list", { items: [{ id: "TASK-1", submission: { url: "", links: [], attachmentId: null } }, { id: "TASK-2" }] }) as any).items).toEqual([{ id: "TASK-1", submission: { url: "", links: [], hasAttachment: false } }, { id: "TASK-2" }]);
  expect((sent("intern.list", { items: [{ id: "INT-1", applicationId: MEERA, application: { id: MEERA, name: "Meera Nair", hasResume: false, accountId: "ACC-intern" } }] }) as any).items[0].application).toEqual({ id: MEERA, name: "Meera Nair", hasResume: false });
});

test("an application leaves with the fields named here, and no others", async () => {
  // Staff get an application as the stored document, so a field a module starts storing leaves with it
  // unless the read table says otherwise. The fixture holds every field today's code stores; when a
  // module adds one, add it to the fixture and decide here whether it may leave.
  const { ran } = await ranAll();
  const fieldsOf = (answers: unknown[], rows: (answer: any) => any[]) => [...new Set(answers.flatMap(rows).flatMap(row => Object.keys(row)))].sort();
  const always = [
    "id", "name", "email", "programId", "program", "schedule", "batch", "status", "statusChangedOn", "appliedOn", "version", "source", "test", "inviteId", "possibleDuplicates", "projectIds",
    "college", "skills", "bio", "hasVideo", "hasResume", "workMode", "duration", "initials", "avatarColor", "history",
    "assignedToName", "assignedOn", "bookmarked", "bookmarkedByName", "bookmarkedOn", "score", "scoreCount", "reviewReminderSentOn", "aiScore", "aiRecommendation", "aiReviewStatus", "aiReviewedOn", "withdrawnOn",
  ];
  const onePerson = ["linkedin", "linkedinKey", "github", "githubAccount", "videoUrl", "withdrawalReason", "otherApplications"];
  const list = (include: string[]) => fieldsOf(ran.get("application.list")!.answers.map(answer => sent("application.list", answer, { include })), answer => answer.items);
  const one = (include: string[]) => fieldsOf(ran.get("application.get")!.answers.map(answer => sent("application.get", answer, { include })), answer => [answer]);
  // The list adds only the reminder state of an open offer. (It takes no include; even if it did, nothing more would leave.)
  expect(list([])).toEqual([...always, "offerReminder"].sort());
  expect(one([])).toEqual([...always, ...onePerson].sort());
  expect(one(["contact"])).toEqual([...always, ...onePerson, "phone", "location"].sort());
  expect(one(["notes"])).toEqual([...always, ...onePerson, "notes"].sort());
  // What the handlers hand over before anything is taken out: the difference is what the read table and the never-keys remove.
  const stored = fieldsOf(ran.get("application.get")!.answers, answer => [answer]);
  expect(stored.filter(name => !one(["contact", "notes"]).includes(name))).toEqual(["accountId", "assignedTo", "bookmarkedBy", "resumeAttachmentId", "slackAccount", "slackAccountPrevious", "slackUnlinked", "testSubmittedBy"]);
  // And the one name the staff API adds itself: whether there is a resume, in place of the resume's id.
  expect(one(["contact", "notes"]).filter(name => !stored.includes(name))).toEqual(["hasResume"]);
  expect((sent("application.get", ran.get("application.get")!.plain) as any).githubAccount).toEqual({ login: "profile-link", connectedOn: expect.any(String) });
});

test("a policy receipt is cut down to its date and versions", async () => {
  const { ran } = await ranAll();
  const receipts = [
    (sent("offer.versions", ran.get("offer.versions")!.plain) as any[])[0].policyAcceptance,
    (sent("application.workflow", ran.get("application.workflow")!.plain) as any).offer.policyAcceptance,
    (sent("offer.list", ran.get("offer.list")!.plain) as any).items.find((row: any) => row.policyAcceptance).policyAcceptance,
  ];
  for (const receipt of receipts) expect(Object.keys(receipt).sort()).toEqual(["acceptedAt", "policyVersion", "version"]);
});

test("the other applicant in a possible-copy note is never named, and the share of matching files stays", async () => {
  const { ran } = await ranAll();
  const answer = sent("publicAssignment.aiReview", ran.get("publicAssignment.aiReview")!.plain) as any;
  expect(has(ran.get("publicAssignment.aiReview")!.plain, "Omar Khan's hand-in")).toBe(true);
  expect(has(answer, "Omar Khan") || has(answer, OMAR)).toBe(false);
  expect(answer.outcome.copyOf).toEqual({ percent: 80 });
  expect(answer.outcome.result).toEqual({ summary: "Works.", strengths: ["Clear README."] });
});

test("what the AI read off a resume about reaching the person is never sent, and its links only as contact", async () => {
  const { ran } = await ranAll();
  const plain = ran.get("application.aiReview")!.plain;
  expect((plain as any).outcome.result.candidate.phone).toBe("+91 90000 00000");
  const byDefault = sent("application.aiReview", plain) as any, asked = sent("application.aiReview", plain, { include: ["contact"] }) as any;
  expect(Object.keys(byDefault.outcome.result).sort()).toEqual(["concerns", "confidence", "education", "experience", "language", "projects", "score", "scores", "skills", "strengths", "summary"]);
  expect(asked.outcome.result.candidate).toBeUndefined();
  expect(asked.outcome.result.links).toEqual(["https://wa.me/919000000000"]);
});

test("the resume review's own sentences about another name or email leave without the name and the address", () => {
  // The real check (modules/ai-review/review.ts), on a resume that belongs to somebody else. A name can hold brackets of its own.
  for (const [name, email] of [["Zara Other", "zara.other@example.com"], ["Zara (Zee) Other", "zara(zee)@example.com"]] as const) {
    const written = consistencyConcerns({ candidate: { name, email, phone: "", location: "" }, language: "English" } as any, { name: "Meera Nair", email: "meera@example.com" });
    expect(written.length).toBe(2);
    expect(written.every(sentence => sentence.includes(name) || sentence.includes(email))).toBe(true);
    const answer = { status: "done", outcome: { status: "done", reason: "", result: { concerns: ["No internships yet.", ...written, "Only one project."] } } };
    for (const include of [[], ["contact", "notes"]]) {
      expect((sent("application.aiReview", answer, { include }) as any).outcome.result.concerns).toEqual([
        "No internships yet.", "The name on the resume doesn't match the applicant. Check the right file was uploaded.", "The resume email differs from the application email.", "Only one project.",
      ]);
    }
  }
  // The other two checks name nobody and stay as written.
  const plain = consistencyConcerns({ candidate: { name: "Meera Nair", email: "", phone: "", location: "" }, language: "Hindi" } as any, { name: "Meera Nair", email: "meera@example.com" });
  expect((sent("application.aiReview", { outcome: { result: { concerns: plain } } }) as any).outcome.result.concerns).toEqual(["The resume has no email or phone number.", "The resume is mainly in Hindi."]);
});

test("what the AI service said when a review broke never leaves, and the reason still says that it broke", async () => {
  // The two real review queues, each with a review that fails the way a refused request does.
  const store = createMemoryDb(), unused = (async () => { throw new Error("not used here"); }) as any;
  const broken = async () => { throw new Error(AI_SERVICE_SAID); };
  store.seed("applications", [{ _id: "A-1", name: "Meera Nair", email: "meera@example.com", program: "Software Engineer Intern", programId: "software-engineer", skills: [], resumeAttachmentId: "F-1" }]);
  store.seed("files", [{ _id: "F-1", kind: "resume", status: "ready", name: "cv.pdf" }]);
  const hand = (id: string) => ({ _id: id, assignmentId: "PA-1", applicationId: "A-1", title: "Build a small site", brief: "Build it.", criteria: [], deliverables: [], submission: { notes: "Done.", submittedAt: "2026-12-01T00:00:00.000Z", version: 1 } });
  store.seed("applicant_assignments", [hand("PAS-gave-up"), hand("PAS-waiting")]);

  const resumes = createAiReviews({ collection: store.collection as any, transact: unused });
  await resumes.enqueue("A-1", "F-1");
  expect(await resumes.process({ readFile: async () => new Uint8Array(), analyze: broken }, 1)).toBe(1);
  const resume = JSON.parse(JSON.stringify(await resumes.execute("application.aiReview", { applicationId: "A-1" }, admin, "")));
  expect(resume.outcome.reason).toBe(`The AI review failed: ${AI_SERVICE_SAID}`);
  expect(sent("application.aiReview", resume, { include: ["contact", "notes"] })).toEqual({ ...resume, outcome: { ...resume.outcome, reason: "The AI review failed." } });

  const handIns = createAssignmentAi({ collection: store.collection as any, transact: unused });
  await handIns.enqueue(hand("PAS-gave-up"));
  expect(await handIns.process({ analyze: broken }, 1)).toBe(1);
  const gaveUp = JSON.parse(JSON.stringify(await handIns.execute("publicAssignment.aiReview", { id: "PAS-gave-up" }, admin, "")));
  expect([gaveUp.status, gaveUp.outcome.reason, gaveUp.outcome.facts.repo.reason]).toEqual(["manual", `The AI review failed: ${AI_SERVICE_SAID}`, `The AI review failed: ${AI_SERVICE_SAID}`]);
  const left = sent("publicAssignment.aiReview", gaveUp) as any;
  expect([left.status, left.outcome.status, left.outcome.reason, left.outcome.facts.repo]).toEqual(["manual", "manual", "The AI review failed.", { ok: false, reason: "The AI review failed." }]);

  // A failure that will be tried again is kept beside the waiting hand-in, in the service's own words.
  await handIns.enqueue(hand("PAS-waiting"));
  await handIns.process({ analyze: async () => { throw new TransientAiError(AI_SERVICE_SAID); } }, 1);
  const waiting = JSON.parse(JSON.stringify(await handIns.execute("publicAssignment.aiReview", { id: "PAS-waiting" }, admin, "")));
  expect([waiting.status, waiting.error, waiting.attempts]).toEqual(["pending", AI_SERVICE_SAID, 1]);
  expect(sent("publicAssignment.aiReview", waiting)).toEqual({ status: "pending", step: "", attempts: 1, queuedAt: waiting.queuedAt, completedAt: null, outcome: null });
  for (const [method, answer] of [["application.aiReview", resume], ["publicAssignment.aiReview", gaveUp], ["publicAssignment.aiReview", waiting]] as const) {
    expect(has(answer, "org_VENDORCANARY")).toBe(true);
    expect(has(sent(method, answer, { include: ["contact", "notes"] }), "org_VENDORCANARY")).toBe(false);
  }
  // Reasons the portal words itself are passed on as they are.
  for (const reason of ["The PDF is password-protected.", "The AI review could not be completed.", "GitHub refused the repository download (HTTP 404).", ""]) {
    expect((sent("application.aiReview", { outcome: { reason } }) as any).outcome.reason).toBe(reason);
    expect((sent("publicAssignment.aiReview", { outcome: { reason, facts: { repo: { ok: false, reason } } } }) as any).outcome).toEqual({ reason, facts: { repo: { ok: false, reason } } });
  }
});

test("where Zoom's own words were the only sign of a failure, a sentence of the portal's says so in their place", async () => {
  const { ran } = await ranAll();
  const failed = "This step failed. The dashboard shows what went wrong.";
  const standup = sent("attendance.standup.get", ran.get("attendance.standup.get")!.plain) as any;
  expect(standup.plan).toMatchObject({ startTime: "11:00", error: failed });
  expect([standup.standup.registrationError, standup.standup.closeError, standup.standup.join]).toEqual([failed, failed, { ready: false, error: failed }]);
  expect(standup.standup.failed).toEqual([{ applicationId: MEERA, name: "Meera Nair", message: failed }]);
  expect((sent("attendance.setup", ran.get("attendance.setup")!.plain) as any).teams[0].plan).toMatchObject({ startTime: "11:00", error: failed });
  // A step that did not fail says nothing, before and after: an empty text or none is left alone.
  for (const nothing of [null, ""]) expect((sent("attendance.standup.get", { plan: { error: nothing }, standup: { registrationError: nothing, closeError: nothing, join: null, failed: [{ applicationId: MEERA, message: "" }] } }) as any)).toEqual({ plan: { error: nothing }, standup: { registrationError: nothing, closeError: nothing, join: null, failed: [{ applicationId: MEERA, message: "" }] } });
  // The notes of a sync go; how the sync stands, and whether each try worked, stay.
  const detail = sent("attendance.session", ran.get("attendance.session")!.plain) as any, list = sent("attendance.sessions", ran.get("attendance.sessions")!.plain) as any;
  for (const session of [detail.session, list.items[0]]) {
    expect("syncMessage" in session).toBe(false);
    expect(session.syncStatus).toBe("Completed");
    // Newest first, as the portal lists them.
    expect(session.syncLog).toEqual([{ at: "2026-12-01T06:00:00.000Z", manual: false, ok: true, connections: 2 }, { at: "2026-12-01T05:30:00.000Z", manual: false, ok: false }]);
  }
});

test("what a staff member typed into the timeline leaves only as a note about one person, and interview times always leave", async () => {
  // The real offer and interview handlers write the timeline here, so this test follows their wording, not a copy of it.
  const store = createMemoryDb();
  const collection = (name: string) => {
    const found: any = store.collection(name);
    // Two things the handlers use that the stand-in lacks: replacing a row, and creating the row an update did not find.
    found.replaceOne ??= async (filter: any, row: any, options: any = {}) => { const index = found.rows.findIndex((item: any) => matches(item, filter)); if (index >= 0) found.rows[index] = structuredClone(row); else if (options.upsert) found.rows.push(structuredClone(row)); };
    if (!found.upserts) {
      const update = found.findOneAndUpdate.bind(found);
      found.findOneAndUpdate = async (filter: any, change: any, options: any = {}) => { if (options.upsert && !(await found.findOne(filter))) await found.updateOne(filter, { $setOnInsert: change.$setOnInsert || {} }, { upsert: true }); return update(filter, change, options); };
      found.upserts = true;
    }
    return found;
  };
  const typed = { offer: "TYPED why this offer is longer", instant: "TYPED why this one was fast-tracked", revision: "TYPED why the dates move", withdrawn: "TYPED why the revision was taken back", inPerson: "TYPED how the student agreed", cancelled: "TYPED why the interview is off" };
  const [FORMAL, INSTANT, IN_PERSON, INTERVIEWED] = [201, 202, 203, 204].map(applicationId);
  const applicant = (id: string, status: string) => ({ _id: id, name: "Asha Applicant", email: "asha.applicant@example.com", programId: "software-engineer", program: "Software Engineer Intern", schedule: "part_time", status, version: 1, history: [] });
  store.seed("settings", [{ _id: "program", duration: "1 month", scheduleRevision: "config1" }]);
  store.seed("programs", [{ _id: "software-engineer", stipend: 5000 }]);
  store.seed("applications", [applicant(FORMAL!, "Selected"), applicant(INSTANT!, "Applied"), applicant(IN_PERSON!, "Applied"), applicant(INTERVIEWED!, "Shortlisted")]);

  const offers = createOfferSchedules(collection), start = "2090-11-24";
  const reviewed = (id: string, extra: Record<string, unknown> = {}) => offers.execute("offer.preview", { applicationId: id, startOn: start, ...extra }, admin);
  await offers.execute("offer.send", { ...await reviewed(FORMAL!), stipend: 100, reason: typed.offer }, admin);
  await offers.execute("offer.accept", { applicationId: FORMAL, version: 1 }, { id: "ACC-applicant", role: "intern", applicationId: FORMAL } as Principal);
  await offers.execute("offer.revise", { applicationId: FORMAL, startOn: "2091-01-01", reason: typed.revision, configRevision: "config1", revising: true }, admin);
  await offers.execute("offer.revision.withdraw", { applicationId: FORMAL, version: 2, reason: typed.withdrawn }, admin);
  await offers.execute("offer.send", { ...await reviewed(INSTANT!, { route: "instant" }), stipend: 100, reason: typed.instant }, admin);
  await offers.execute("offer.enrollDirect", { ...await reviewed(IN_PERSON!, { direct: true }), stipend: 0, agreementNote: typed.inPerson }, admin);

  const lifecycle = createLifecycle({ collection: collection as any, transact: (async (_key: string, _actor: unknown, _input: unknown, run: (session: unknown) => Promise<unknown>) => run({})) as any, outbox: { enqueue: async () => {}, enqueueMany: async () => {} } as any });
  const first = new Date(Date.now() + 3 * 86_400_000).toISOString(), second = new Date(Date.now() + 4 * 86_400_000).toISOString();
  await lifecycle.execute("interview.schedule", { applicationId: INTERVIEWED, scheduledAt: first, meetingUrl: "https://meet.example.com/room" }, admin, "schedule");
  await lifecycle.execute("interview.cancel", { applicationId: INTERVIEWED, reason: typed.cancelled }, admin, "cancel");
  await lifecycle.execute("interview.schedule", { applicationId: INTERVIEWED, scheduledAt: second, meetingUrl: "https://meet.example.com/room" }, admin, "reschedule");

  // As application.list and application.get hand an application to staff (app/command-dispatcher.ts:139-143).
  const asStaff = (id: string) => { const { _id, ...row } = JSON.parse(JSON.stringify(store.collection("applications").rows.find(row => row._id === id))); return { ...row, id: _id }; };
  const people = [FORMAL!, INSTANT!, IN_PERSON!, INTERVIEWED!].map(asStaff), everything = Object.values(typed);
  const entries = people.flatMap(row => row.history as { title: string; detail: string; date: string }[]);
  // The handlers did write every one of these texts into a timeline…
  for (const text of everything) expect(`${text}: ${entries.some(entry => entry.detail.includes(text))}`).toBe(`${text}: true`);
  // …each under a title the read table knows as a staff note. A new entry that carries typed text must be added there.
  const noteTitles = (STAFF_API_READS["application.get"]!.notesByValue![0] as Extract<ValueRule, { where: string }>).is.map(String);
  for (const entry of entries) if (everything.some(text => entry.detail.includes(text))) expect(noteTitles).toContain(entry.title);
  expect([...new Set(entries.filter(entry => everything.some(text => entry.detail.includes(text))).map(entry => entry.title))].sort()).toEqual([...noteTitles].sort());

  const listed = sent("application.list", { items: people, total: people.length, page: 1, pageSize: 20 }) as { items: typeof people };
  for (const text of everything) expect(`${text}: ${has(listed, text)}`).toBe(`${text}: false`);
  // Every entry is still there with its title and date: only the typed detail is gone.
  expect(listed.items.map(row => row.history.map((entry: any) => [entry.title, entry.date]))).toEqual(people.map(row => row.history.map((entry: any) => [entry.title, entry.date])));
  expect(listed.items.flatMap(row => row.history).filter((entry: any) => !("detail" in entry)).map((entry: any) => entry.title).sort()).toEqual(entries.filter(entry => noteTitles.includes(entry.title)).map(entry => entry.title).sort());
  // Interview times are read from this sentence, so it stays word for word, on the list too.
  expect(listed.items[3]!.history.map((entry: any) => [entry.title, entry.detail])).toEqual([["Interview scheduled", `Interview scheduled for ${first}.`], ["Interview cancelled", undefined], ["Interview rescheduled", `Interview scheduled for ${second}.`]]);

  for (const row of people) {
    const alone = sent("application.get", row), withNotes = sent("application.get", row, { include: ["notes"] }), withContact = sent("application.get", row, { include: ["contact"] });
    for (const text of everything) {
      expect(`${text}: ${has(alone, text) || has(withContact, text)}`).toBe(`${text}: false`);
      expect(has(withNotes, text)).toBe(has(row, text));
    }
    expect((withNotes as any).history).toEqual(row.history);
  }
});

test("a reviewer's words about a hand-in leave only when one person's hand-ins are asked for with notes", () => {
  // A hand-in as the list returns it: the stored document (modules/lifecycle/lifecycle.service.ts:1142, :1154) with its person and task joined on.
  const row = { id: "SUB-1", taskId: "TASK-1", applicationId: MEERA, version: 1, notes: "The header is sticky now.", url: "https://github.com/example/portal/pull/1", attachmentId: "FILE-9", submittedOn: "2026-12-01T10:00:00.000Z", status: "Changes requested",
    feedback: "Tighten the tests before I look again.", reviewedOn: "2026-12-02T10:00:00.000Z", reviewerAccountId: "ACC-admin", application: { id: MEERA, name: "Meera Nair", email: "meera@example.com", accountId: "ACC-intern" }, task: { id: "TASK-1", title: "Fix the header" } };
  const answer = { items: [row, { ...row, id: "SUB-2", applicationId: KABIR }], total: 2, page: 1, pageSize: 20 };
  // The file's id goes, and what is left of it is that there is a file.
  const kept = { id: "SUB-1", taskId: "TASK-1", applicationId: MEERA, version: 1, notes: row.notes, url: row.url, hasAttachment: true, submittedOn: row.submittedOn, status: row.status, reviewedOn: row.reviewedOn, application: { id: MEERA, name: "Meera Nair", email: "meera@example.com" }, task: row.task };
  expect((sent("submission.list", answer) as any).items[0]).toEqual(kept);
  expect((sent("submission.list", answer, { include: ["contact"] }) as any).items[0]).toEqual(kept);
  expect((sent("submission.list", answer, { include: ["notes"] }) as any).items[0]).toEqual({ ...kept, feedback: row.feedback });
  // The staff API takes include on this list only together with the person: see the rule's own test above, and the engine's in staff-api.test.ts.
  expect(STAFF_API_READS["submission.list"]).toMatchObject({ person: "applicationId", testParams: { applicationId: { kind: "person" } } });
  expect(STAFF_API_READS["submission.list"]!.required).toBeUndefined();
});

test("a link for staff only leaves without its address and note, on projects and on tasks", () => {
  const links = [{ ...SHARED_LINK, access: { [MEERA]: { status: "granted", updatedBy: "ACC-admin" } } }, STAFF_ONLY_LINK, { id: "LNK-old", kind: "other", label: "Saved before links had a setting", url: "https://example.com/old", note: "Old." }];
  const shown = [SHARED_LINK, { id: "LNK-staff", kind: "environment", label: "Admin panel", visibleToInterns: false }, links[2]];
  for (const method of ["project.list", "task.list"]) {
    const answer = sent(method, { items: [{ id: "ROW-1", name: "Portal polish", links }, { id: "ROW-2", links: [] }, { id: "ROW-3" }], total: 3 }, { include: ["contact", "notes"] }) as any;
    expect(answer.items.map((row: any) => row.links)).toEqual(method === "project.list" ? [shown, [], undefined] : [[links[0], shown[1], links[2]], [], undefined]);
    expect(has(answer, "STAFF-ONLY-CANARY")).toBe(false);
  }
  // What a person handed in is their work, not a staff link: it stays whole. Of a file handed in with it, only that there is one.
  const handedIn = { url: "https://github.com/example/portal/pull/1", links: [{ label: "Preview", url: "https://preview.example.com/1" }], attachmentId: "FILE-9" };
  expect((sent("task.list", { items: [{ id: "TASK-1", links: [], submission: handedIn }] }) as any).items[0].submission).toEqual({ url: handedIn.url, links: handedIn.links, hasAttachment: true });
});

test("phone, location and staff notes leave only on a one-person read that asks for them", async () => {
  const { ran } = await ranAll();
  for (const method of methods) {
    const byDefault = ran.get(method)!.answers.map(answer => sent(method, answer));
    for (const value of [...CONTACT, ...NOTES]) expect(`${method}: ${has(byDefault, value) ? value : ""}`).toBe(`${method}: `);
  }
  const asked = (method: string, include: string[]) => sent(method, ran.get(method)!.plain, { include });
  // With include, on the reads that take it, each comes back.
  expect(has(asked("application.get", ["contact"]), "+91 90000 00000") && has(asked("application.get", ["contact"]), "Pune")).toBe(true);
  expect(has(asked("application.get", ["contact"]), "Strong portfolio.")).toBe(false);
  expect(has(asked("application.get", ["notes"]), "Strong portfolio.")).toBe(true);
  expect(has(asked("application.get", ["notes"]), "+91 90000")).toBe(false);
  expect(has(asked("application.workflow", ["contact"]), "Kochi")).toBe(true);
  for (const note of ["Did not reply for two weeks.", "Family emergency.", "Agreed on a call on Monday."]) expect(has(asked("application.workflow", ["notes"]), note)).toBe(true);
  expect(has(asked("review.list", ["notes"]), "Good communicator.")).toBe(true);
  expect(has(asked("offer.versions", ["notes"]), "Agreed on a call on Monday.")).toBe(true);
  expect(has(asked("publicAssignment.forApplication", ["notes"]), "Clean code, thin tests.")).toBe(true);
  expect(has(asked("checkin.list", ["notes"]), "Nice work.")).toBe(true);
  for (const note of ["Did not reply for two weeks.", "Family emergency.", "Issued by mistake."]) expect(has(asked("warnings.history", ["notes"]), note)).toBe(true);
  // And the handlers do return them on lists, where nothing can ask for them back.
  const raw = (method: string) => ran.get(method)!.answers;
  expect(has(raw("application.list"), "Strong portfolio.") && has(raw("application.list"), "+91 90000 00000")).toBe(true);
  expect(has(raw("onboarding.reviewQueue"), "Delhi") && has(raw("publicAssignment.submissions"), "Clean code, thin tests.")).toBe(true);
  expect(has(raw("warnings.overview"), "Did not reply for two weeks.") && has(raw("attendance.session"), "Was sitting an exam.")).toBe(true);
});

test("profile links and a withdrawal reason leave only on a read about one person", async () => {
  const { ran } = await ranAll();
  for (const [method, rule] of rules) {
    const answers = ran.get(method)!.answers.map(answer => sent(method, answer, { include: ["contact", "notes"] }));
    if (rule.test.kind !== "person") expect(`${method}: ${has(answers, "profile-link")}`).toBe(`${method}: false`);
    if (method !== "application.get") expect(`${method}: ${has(answers, "Took another offer.")}`).toBe(`${method}: false`);
  }
  expect(has(sent("application.get", ran.get("application.get")!.plain), "https://www.linkedin.com/in/profile-link")).toBe(true);
  expect(has(sent("publicAssignment.forApplication", ran.get("publicAssignment.forApplication")!.plain), "https://github.com/profile-link")).toBe(true);
  // Work a person handed in is not a profile link: it stays on the list.
  expect(has(sent("publicAssignment.submissions", ran.get("publicAssignment.submissions")!.plain), "https://github.com/example/site")).toBe(true);
  for (const method of ["application.list", "publicAssignment.submissions", "team.get", "team.unassigned"]) expect(`${method}: ${has(ran.get(method)!.answers, "profile-link")}`).toBe(`${method}: true`);
  expect(has(ran.get("application.list")!.answers, "Took another offer.")).toBe(true);
});

test("a Test-mode key gets shared content without the real numbers inside it", async () => {
  const { ran } = await ranAll();
  const forTest = (method: string) => sent(method, ran.get(method)!.plain, { testKey: true }) as any, forReal = (method: string) => sent(method, ran.get(method)!.plain) as any;
  expect(Object.keys(forReal("program.list").items[0])).toEqual(expect.arrayContaining(["applications", "interns"]));
  expect(Object.keys(forTest("program.list").items[0])).not.toEqual(expect.arrayContaining(["applications"]));
  expect(Object.keys(forTest("program.list").items[0])).not.toEqual(expect.arrayContaining(["interns"]));
  expect("applications" in forTest("program.get") || "interns" in forTest("program.get")).toBe(false);
  expect(forReal("handbook.get").versions[0].acknowledgements).toBe(1);
  expect("acknowledgements" in forTest("handbook.get").versions[0]).toBe(false);
  expect(forReal("warnings.overview").policy.lastRun).toMatchObject({ checked: 4, due: 1 });
  expect(forTest("warnings.overview").policy.lastRun).toEqual({ day: "2026-12-01", at: "2026-12-01T05:00:00.000Z", mode: "preview" });
  expect(forReal("attendance.setup").events.total).toBe(1);
  expect(forTest("attendance.setup").events).toEqual({});
});
