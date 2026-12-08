"use client";

import { Pill } from "../kit";
import { scoreTone } from "@/lib/intern/project-library-model.mjs";
import styles from "./project-library.module.css";

/** Skill chips; resume-derived skills are shown dashed (only to staff who may see resume data). */
export function SkillChips({ skills = [], resume = [], kind }) {
  if (!skills.length && !resume.length) return null;
  return (
    <span className={styles.chips}>
      {skills.map((skill) => <span key={skill.slug || skill} className={styles.chip} data-kind={kind}>{skill.name || skill}</span>)}
      {resume.map((skill) => <span key={`r-${skill.slug}`} className={styles.chip} data-kind="resume" title="From their resume">{skill.name}</span>)}
    </span>
  );
}

export const ScorePill = ({ score }) => <Pill tone={scoreTone(score)} title="Match score out of 100: skills 65, workload 15, time 10, variety 10">{score}</Pill>;

export function Reasons({ reasons = [], limit = 4 }) {
  return <ul className={styles.reasons}>{reasons.slice(0, limit).map((reason) => <li key={reason}>{reason}</li>)}</ul>;
}
