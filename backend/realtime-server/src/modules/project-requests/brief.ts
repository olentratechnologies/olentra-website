import { daysBetween, type Person } from "../project-library/matching";

/**
 * What an agent learns about the intern a project is requested for: enough to size and aim one
 * project, never who they are. No name, email, college, résumé or résumé-derived skills; the skills
 * are the ones the intern typed, mapped onto the standard skill list.
 */
export type RequestBrief = {
  programId: string; programName: string;
  /** The role's internship length in days, when the role sets one. */
  internshipLengthDays: number | null;
  /** Days from the project's start (today, or the intern's later start) to their last day; null when unknown. */
  daysLeft: number | null;
  /** The project length staff asked for; the project must run exactly this many days. */
  lengthDays: number;
  schedule: "full_time" | "part_time";
  skills: { slug: string; name: string }[];
};

export const MIN_LENGTH = 7, MAX_LENGTH = 120, DEFAULT_LENGTH = 14;
const validDay = (value: string | null): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));

/** Days the intern has left from when a new project would start; null when their end date is unknown. */
export function daysLeftFor(person: Pick<Person, "startOn" | "endOn">, today: string) {
  if (!validDay(person.endOn)) return null;
  const start = validDay(person.startOn) && person.startOn > today ? person.startOn : today;
  return Math.max(0, daysBetween(start, person.endOn) + 1);
}

/** The project lengths staff may ask for: 7 days up to the days left and the role's length (at most 120). */
export function lengthBounds(daysLeft: number | null, internshipLengthDays: number | null) {
  const max = Math.min(MAX_LENGTH, daysLeft ?? MAX_LENGTH, internshipLengthDays ?? MAX_LENGTH);
  return { min: MIN_LENGTH, max, default: Math.max(MIN_LENGTH, Math.min(DEFAULT_LENGTH, max)), possible: max >= MIN_LENGTH };
}

export function buildBrief({ person, programName, internshipLengthDays, lengthDays, today, names }: {
  person: Person; programName: string; internshipLengthDays: number | null; lengthDays: number; today: string; names: (slug: string) => string;
}): RequestBrief {
  return {
    programId: person.programId, programName, internshipLengthDays, daysLeft: daysLeftFor(person, today), lengthDays,
    schedule: person.schedule, skills: [...person.skills].sort().map(slug => ({ slug, name: names(slug) })),
  };
}
