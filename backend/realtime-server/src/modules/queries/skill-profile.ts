import type { Collection, Document } from "mongodb";
import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import { can } from "../access/policy";
import { requireMentorIntern } from "../access/mentor-scope";
import { CRITERIA } from "../ai-review/review";
import { canReadInternResumes } from "../files/resume-access";
import { publicAssignmentStatus } from "../public-assignments/public-assignment-config.mjs";

type Row = Document & { _id: string };
type CollectionOf = (name: string) => Collection<Row>;

export const SKILL_PROFILE_METHOD = "intern.skillProfile";
const OPEN_TASKS = ["Todo", "In progress", "Changes requested"];

const text = (value: unknown, max = 2000) => typeof value === "string" ? value.trim().slice(0, max) : "";
const texts = (value: unknown, max = 40, length = 300) => Array.isArray(value) ? value.map(item => text(item, length)).filter(Boolean).slice(0, max) : [];
const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
const iso = (value: unknown) => value instanceof Date ? value.toISOString() : typeof value === "string" ? value : null;
const webLink = (value: string) => /^https?:\/\//i.test(value) ? value : "";

/**
 * The AI résumé review as staff who form teams may see it: scores, summary, strengths, concerns,
 * education, experience, projects and skills. The candidate block (name, email, phone, location)
 * is never included, and only web links are kept.
 */
export function resumeReviewForTeams(row: Row | null | undefined) {
  if (!row) return null;
  if (row.status === "queued") return { status: "pending" as const };
  const outcome = row.outcome || {};
  const result = outcome.result || null;
  const scores = result?.scores || {};
  return {
    status: row.status === "done" ? "done" as const : "manual" as const,
    score: number(outcome.score), recommendation: text(outcome.recommendation, 40),
    reviewedAt: iso(row.completedAt),
    criteria: result ? CRITERIA.map(criterion => ({ id: criterion.id, label: criterion.label, score: number(scores[criterion.id]) })) : [],
    summary: text(result?.summary), strengths: texts(result?.strengths, 12), concerns: texts(result?.concerns, 12),
    skills: texts(result?.skills, 40, 60),
    education: (Array.isArray(result?.education) ? result.education : []).slice(0, 8).map((item: any) => ({ institution: text(item?.institution, 160), degree: text(item?.degree, 120), field: text(item?.field, 120), years: text(item?.years, 40) })),
    experience: (Array.isArray(result?.experience) ? result.experience : []).slice(0, 10).map((item: any) => ({ role: text(item?.role, 120), organization: text(item?.organization, 160), duration: text(item?.duration, 60), highlights: texts(item?.highlights, 6) })),
    projects: (Array.isArray(result?.projects) ? result.projects : []).slice(0, 12).map((item: any) => ({ name: text(item?.name, 160), description: text(item?.description, 600), technologies: texts(item?.technologies, 15, 60) })),
    links: texts(result?.links, 10).map(webLink).filter(Boolean),
  };
}

/** The latest qualification hand-in: what was asked, what they handed in, and how it scored. */
export function handInForTeams(row: Row | null | undefined, ai: Row | null | undefined) {
  if (!row) return null;
  const labels = new Map((Array.isArray(row.criteria) ? row.criteria : []).map((item: any) => [String(item?.id), text(item?.label, 160) || String(item?.id)]));
  const review = row.review && typeof row.review === "object" ? row.review : null;
  const outcome = ai?.status && ai.status !== "queued" ? ai.outcome || null : null;
  return {
    title: text(row.title, 200), status: publicAssignmentStatus(row),
    submittedAt: iso(row.submission?.submittedAt), late: Boolean(row.submission?.late),
    deliverables: (Array.isArray(row.deliverables) ? row.deliverables : []).flatMap((item: any) => {
      const value = text(row.submission?.[item?.id], 1500);
      return value ? [{ label: text(item?.label, 160), type: text(item?.type, 20), value }] : [];
    }),
    // The decision and scores; the reviewer's free-text notes stay with the applicant record.
    review: review ? { decision: text(review.decision, 40), total: number(review.total), max: number(review.max), reviewedAt: iso(review.reviewedAt), scores: Object.entries(review.scores || {}).map(([id, score]) => ({ id, label: labels.get(id) || id, score: number(score) })) } : null,
    ai: outcome ? {
      score: number(outcome.score), readiness: text(outcome.readiness, 40),
      summary: text(outcome.result?.summary), strengths: texts(outcome.result?.strengths, 10), concerns: texts(outcome.result?.concerns, 10),
      // Whose work it resembles stays private; only that it does.
      similarPercent: number(outcome.copyOf?.percent),
    } : ai?.status === "queued" ? { pending: true } : null,
  };
}

/**
 * `intern.skillProfile`: everything about one joined intern's skills for staff who form teams
 * ("View intern profiles"): their own profile, the AI résumé review, the qualification hand-in
 * and how their internship is going (counts only). Applicants are never reachable here.
 */
export function createSkillProfiles(collection: CollectionOf) {
  const applications = collection("applications"), interns = collection("interns");
  return {
    supports: (method: string) => method === SKILL_PROFILE_METHOD,
    async execute(params: Record<string, any>, actor: Principal | null) {
      if (actor?.role !== "company" || !can(actor, "interns.read") || !can(actor, "interns.profiles")) throw new DomainError("FORBIDDEN", "Your internship staff role does not allow this action.");
      const applicationId = text(params.applicationId, 120);
      if (!applicationId) throw new DomainError("INVALID_REQUEST", "Choose an intern.");
      await requireMentorIntern(actor, interns, applicationId, "You can only see interns you mentor.");
      const [application, intern] = await Promise.all([
        applications.findOne({ _id: applicationId }, { projection: { status: 1, name: 1, program: 1, college: 1, schedule: 1, batch: 1, skills: 1, bio: 1, resumeSummary: 1, github: 1, linkedin: 1, videoUrl: 1, resumeAttachmentId: 1, aiScore: 1, aiRecommendation: 1 } }),
        interns.findOne({ applicationId }, { projection: { status: 1, batch: 1, startOn: 1, endOn: 1, joinedOn: 1 } }),
      ]);
      if (!application || application.status !== "Joined" || !intern) throw new DomainError("NOT_FOUND", "This intern isn't available.");
      const today = new Date().toISOString().slice(0, 10);
      const [review, handIn, tasks, projects] = await Promise.all([
        collection("ai_reviews").findOne({ _id: applicationId }),
        collection("applicant_assignments").find({ applicationId }).sort({ sentAt: -1 }).limit(1).toArray().then(rows => rows[0] || null),
        collection("tasks").find({ applicationId }, { projection: { status: 1, dueOn: 1 } }).limit(2000).toArray(),
        collection("projects").find({ team: applicationId }, { projection: { name: 1, status: 1 } }).limit(50).toArray(),
      ]);
      const handInReview = handIn ? await collection("assignment_ai_reviews").findOne({ _id: handIn._id }) : null;
      const open = tasks.filter(task => OPEN_TASKS.includes(String(task.status)));
      return {
        applicationId,
        profile: {
          name: text(application.name, 120), program: text(application.program, 120), college: text(application.college, 200),
          schedule: text(application.schedule, 20), batch: text(intern.batch || application.batch, 60),
          skills: texts(application.skills, 40, 60), bio: text(application.bio) || text(application.resumeSummary),
          github: webLink(text(application.github, 400)), linkedin: webLink(text(application.linkedin, 400)), videoUrl: webLink(text(application.videoUrl, 400)),
          hasResume: Boolean(application.resumeAttachmentId), canViewResume: canReadInternResumes(actor),
          aiScore: number(application.aiScore), aiRecommendation: text(application.aiRecommendation, 40),
        },
        resumeReview: resumeReviewForTeams(review),
        handIn: handInForTeams(handIn, handInReview),
        internship: {
          status: text(intern.status, 40), startOn: text(intern.startOn || intern.joinedOn, 20), endOn: text(intern.endOn, 20),
          tasks: { total: tasks.length, approved: tasks.filter(task => task.status === "Approved").length, open: open.length, overdue: open.filter(task => typeof task.dueOn === "string" && task.dueOn < today).length },
          projects: projects.map(project => ({ id: project._id, name: text(project.name, 160), status: text(project.status, 40) })),
        },
      };
    },
  };
}
