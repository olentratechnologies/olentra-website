"use client";

import { AlertTriangle, ClipboardCheck, FileText, GraduationCap, Sparkles, Target } from "lucide-react";
import { useInternQuery } from "../../useInternQuery";
import { AiRecommendationBadge, AiScore } from "../DashboardUI";
import { IntroVideoPanel } from "../applicant/ApplicantParts";
import { ProfileLinks } from "../public-assignments/CandidateProfile";
import { ErrorState, Skeleton } from "../kit";
import { deliverableLink, handInSummary, mergeSkills } from "@/lib/intern/skill-profile.mjs";
import review from "../ai-review.module.css";
import styles from "./interns.module.css";

function List({ title, items }) {
  if (!items?.length) return null;
  return <div><h3>{title}</h3><ul>{items.map((item, index) => <li key={index}>{item}</li>)}</ul></div>;
}

/**
 * Everything about one joined intern's skills, for staff who form teams ("View intern profiles"):
 * their links and résumé, skills they listed and skills found on the résumé, the AI résumé review
 * (without contact details), the qualification hand-in and how their internship is going.
 */
export function SkillProfileTab({ applicationId, name, onResume }) {
  const query = useInternQuery("intern.skillProfile", { applicationId });
  if (query.error && !query.data) return <ErrorState message={typeof query.error === "string" ? query.error : "The skill profile couldn't load."} onRetry={query.refresh} />;
  if (!query.data) return <div className={styles.skillTab}><Skeleton height={60} radius={12} /><Skeleton height={140} radius={12} /><Skeleton height={180} radius={12} /></div>;
  const { profile, resumeReview, handIn, internship } = query.data;
  const skills = mergeSkills(profile.skills, resumeReview?.skills);
  const tasks = internship.tasks;

  return (
    <div className={styles.skillTab}>
      <section className={styles.skillHead} aria-label="Links and résumé score">
        <ProfileLinks expanded item={{ ...profile, id: applicationId, name }} onResume={profile.canViewResume && onResume ? () => onResume({ applicationId, name }) : undefined} />
        <div className={styles.skillScore}>
          <span>Résumé score</span>
          <AiScore application={{ aiScore: profile.aiScore }} />
          {profile.aiRecommendation && <AiRecommendationBadge application={{ aiRecommendation: profile.aiRecommendation }} />}
        </div>
      </section>

      <section aria-labelledby="skills-heading">
        <h3 id="skills-heading" className={styles.subheading}><Sparkles size={14} aria-hidden="true" /> Skills</h3>
        {skills.length ? (
          <div className={styles.mergedSkills}>
            {skills.map(({ skill, source }) => (
              <span key={skill} data-source={source} title={source === "both" ? "Listed by the intern and on their résumé" : source === "resume" ? "Found on the résumé only" : "Listed by the intern only"}>{skill}</span>
            ))}
          </div>
        ) : <p className={styles.muted}>No skills listed or found on a résumé.</p>}
        {skills.some((item) => item.source !== "profile") && <p className={styles.skillKey}><i data-source="both" /> On the résumé too <i data-source="profile" /> Listed only <i data-source="resume" /> Résumé only</p>}
        {profile.bio && <p className={styles.bio}>{profile.bio}</p>}
      </section>

      {profile.videoUrl && <IntroVideoPanel url={profile.videoUrl} name={name} />}

      <section aria-labelledby="resume-review-heading">
        <h3 id="resume-review-heading" className={styles.subheading}><FileText size={14} aria-hidden="true" /> Résumé review (AI)</h3>
        {!resumeReview ? <p className={styles.muted}>{profile.hasResume ? "Not reviewed by the AI yet." : "No résumé on file."}</p>
          : resumeReview.status === "pending" ? <p className={styles.muted}>The AI is reviewing this résumé.</p>
            : (
              <div className={styles.reviewBlock}>
                {resumeReview.summary && <p>{resumeReview.summary}</p>}
                {resumeReview.criteria.length > 0 && (
                  <dl className={review.criteria}>
                    {resumeReview.criteria.map((criterion) => (
                      <div key={criterion.id}>
                        <dt>{criterion.label}</dt>
                        <dd><span className={review.bar} aria-hidden="true"><span style={{ width: `${(criterion.score || 0) * 10}%` }} /></span>{criterion.score == null ? "—" : `${Number(criterion.score).toFixed(0)}/10`}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                <div className={review.columns}>
                  <List title="Strengths" items={resumeReview.strengths} />
                  <List title="Concerns" items={resumeReview.concerns} />
                </div>
                {resumeReview.projects.length > 0 && (
                  <div className={styles.projectsRead}>
                    <h4>Projects on the résumé</h4>
                    <ul>{resumeReview.projects.map((project, index) => (
                      <li key={index}>
                        <strong>{project.name || "Project"}</strong>
                        {project.description && <p>{project.description}</p>}
                        {project.technologies.length > 0 && <span className={styles.techList}>{project.technologies.map((tech) => <i key={tech}>{tech}</i>)}</span>}
                      </li>
                    ))}</ul>
                  </div>
                )}
                <div className={review.columns}>
                  {resumeReview.experience.length > 0 && <div><h3>Experience</h3><ul>{resumeReview.experience.map((row, index) => <li key={index}>{[row.role, row.organization].filter(Boolean).join(" at ")}{row.duration ? ` (${row.duration})` : ""}{row.highlights.length ? <small className={styles.highlights}>{row.highlights.join(" · ")}</small> : null}</li>)}</ul></div>}
                  {resumeReview.education.length > 0 && <div><h3><GraduationCap size={13} aria-hidden="true" /> Education</h3><ul>{resumeReview.education.map((row, index) => <li key={index}>{[row.degree, row.field].filter(Boolean).join(", ")}{row.institution ? ` — ${row.institution}` : ""}{row.years ? ` (${row.years})` : ""}</li>)}</ul></div>}
                </div>
              </div>
            )}
      </section>

      <section aria-labelledby="hand-in-heading">
        <h3 id="hand-in-heading" className={styles.subheading}><ClipboardCheck size={14} aria-hidden="true" /> Qualification assignment</h3>
        {!handIn ? <p className={styles.muted}>No assignment was sent to this intern.</p> : (
          <div className={styles.reviewBlock}>
            <p className={styles.handInLine}><strong>{handIn.title || "Assignment"}</strong> <span>{handInSummary(handIn)}</span>{handIn.late && <span className={styles.lateTag}>Late</span>}</p>
            {handIn.review?.scores?.length > 0 && (
              <dl className={review.criteria}>
                {handIn.review.scores.map((row) => (
                  <div key={row.id}><dt>{row.label}</dt><dd><span className={review.bar} aria-hidden="true"><span style={{ width: `${(row.score || 0) * 20}%` }} /></span>{row.score == null ? "—" : `${row.score}/5`}</dd></div>
                ))}
              </dl>
            )}
            {handIn.deliverables.length > 0 && (
              <ul className={styles.deliverables}>
                {handIn.deliverables.map((item, index) => {
                  const link = deliverableLink(item.value);
                  return <li key={index}><span>{item.label}</span>{link ? <a href={link} target="_blank" rel="noopener noreferrer">{item.value}</a> : <p>{item.value}</p>}</li>;
                })}
              </ul>
            )}
            {handIn.ai?.pending && <p className={styles.muted}>The AI is reviewing this hand-in.</p>}
            {handIn.ai && !handIn.ai.pending && (
              <>
                <p className={styles.handInAi}><Target size={13} aria-hidden="true" /> AI view{typeof handIn.ai.score === "number" ? `: ${handIn.ai.score.toFixed(1)} / 10` : ""}{handIn.ai.readiness ? ` · ${handIn.ai.readiness}` : ""}</p>
                {handIn.ai.summary && <p>{handIn.ai.summary}</p>}
                <div className={review.columns}>
                  <List title="Strengths" items={handIn.ai.strengths} />
                  <List title="Concerns" items={handIn.ai.concerns} />
                </div>
                {typeof handIn.ai.similarPercent === "number" && <p className={styles.similar}><AlertTriangle size={13} aria-hidden="true" /> Much of the code ({Math.round(handIn.ai.similarPercent)}%) matches another hand-in.</p>}
              </>
            )}
          </div>
        )}
      </section>

      <section aria-labelledby="internship-heading">
        <h3 id="internship-heading" className={styles.subheading}><Target size={14} aria-hidden="true" /> Internship so far</h3>
        <dl className={styles.taskCounts}>
          <div><dt>Tasks approved</dt><dd>{tasks.approved} / {tasks.total}</dd></div>
          <div><dt>Open</dt><dd>{tasks.open}</dd></div>
          <div><dt>Overdue</dt><dd data-warn={tasks.overdue > 0 || undefined}>{tasks.overdue}</dd></div>
        </dl>
        {internship.projects.length > 0 && <p className={styles.muted}>On {internship.projects.map((project) => `${project.name}${project.status ? ` (${project.status})` : ""}`).join(", ")}</p>}
      </section>
    </div>
  );
}
