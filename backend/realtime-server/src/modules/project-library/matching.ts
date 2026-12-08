/**
 * Matching library projects to interns and teams: pure functions, no database. Rule-based on
 * purpose, so every suggestion is explainable, auditable and costs nothing to compute
 * (docs/agent-portal-connection.md).
 */

export type Schedule = "full_time" | "part_time";
export type Person = {
  applicationId: string; name: string; programId: string; batch: string; schedule: Schedule;
  /** Skills from the application (slugs on the skill list). */
  skills: Set<string>;
  /** Skills from the resume review; empty unless the viewer may see resume data. */
  resumeSkills: Set<string>;
  openTasks: number; hasActiveProject: boolean; startOn: string | null; endOn: string | null;
  /** Library projects already given to this person (any time) or marked "not a fit". */
  done: Set<string>; dismissed: Set<string>;
  test: boolean;
  /** Work standing (warnings, leave); absent means nothing on record. */
  standing?: { level: number; excusedUntil: string | null; pauseRecommended: boolean };
};
export type TeamTarget = { teamId: string; name: string; batch: string; members: Person[]; hasActiveProject: boolean; dismissed: Set<string> };
export type Item = {
  id: string; title: string; programIds: string[]; skills: { required: string[]; nice: string[] }; mode: "solo" | "team";
  teamSize: { min: number; max: number }; schedules: Schedule[]; durationDays: number; tasks: { dayOffset: number }[]; maxPerBatch: number;
};
export type Dates = { start: string; dueOn: string; taskDue: string[]; daysLeft: number | null; shortened: boolean; endUnknown: boolean };
export type Match = { libraryId: string; title: string; score: number; reasons: string[]; dates: Dates; usage: number };
export type Ineligible = { libraryId: string; why: string };

const DAY = 86_400_000;
export const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
const validDay = (value: string | null): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));

/**
 * When a project would run: it starts on the later of today and the intern's start, tasks are due
 * `dayOffset` days in, and everything is squeezed (keeping order, at least a day apart) into the
 * days left before the internship's last day. Returns null when it can't fit sensibly.
 */
export function planDates({ today, startOn, endOn, durationDays, offsets }: { today: string; startOn: string | null; endOn: string | null; durationDays: number; offsets: number[] }): Dates | null {
  const start = validDay(startOn) && startOn > today ? startOn : today;
  if (!validDay(endOn)) {
    const taskDue = offsets.map(offset => addDays(start, offset));
    return { start, dueOn: addDays(start, durationDays), taskDue, daysLeft: null, shortened: false, endUnknown: true };
  }
  if (endOn < today) return null;
  // endOn is the internship's last day, so a project can run up to and including it.
  const span = daysBetween(start, endOn);
  if (span < 1) return null;
  const daysLeft = span + 1;
  if (span >= durationDays) {
    return { start, dueOn: addDays(start, durationDays), taskDue: offsets.map(offset => addDays(start, offset)), daysLeft, shortened: false, endUnknown: false };
  }
  if (daysLeft < Math.ceil(durationDays * 0.6) || span < offsets.length) return null;
  const factor = span / durationDays;
  let previous = 0;
  const scaled = offsets.map((offset, index) => {
    const wanted = Math.max(1, Math.round(offset * factor));
    const value = Math.min(span, Math.max(wanted, index > 0 && offset > offsets[index - 1]! ? previous + 1 : previous || 1));
    previous = value;
    return value;
  });
  return { start, dueOn: endOn, taskDue: scaled.map(offset => addDays(start, offset)), daysLeft, shortened: true, endUnknown: false };
}

type Names = (slug: string) => string;
const list = (slugs: string[], names: Names) => slugs.map(names).join(", ");

/** Scores one item for a set of people (one intern, or a team's members). */
function score(people: Person[], item: Item, usage: number, today: string, names: Names): Match | Ineligible {
  const no = (why: string): Ineligible => ({ libraryId: item.id, why });
  if (people.some(person => !item.programIds.includes(person.programId))) return no(people.length > 1 ? "Not every member is in this project's role." : "Not for this intern's role.");
  if (people.some(person => !item.schedules.includes(person.schedule))) return no("Doesn't suit their schedule.");
  if (people.some(person => person.done.has(item.id))) return no(people.length > 1 ? "A member already had this project." : "Already had this project.");
  if (usage >= item.maxPerBatch) return no("Used as often as allowed in this batch.");
  const starts = people.map(person => person.startOn).filter((day): day is string => validDay(day)).sort();
  const ends = people.map(person => person.endOn).filter((day): day is string => validDay(day)).sort();
  const dates = planDates({ today, startOn: starts.at(-1) ?? null, endOn: ends[0] ?? null, durationDays: item.durationDays, offsets: item.tasks.map(task => task.dayOffset) });
  if (!dates) return no("Not enough internship time left.");

  const have = new Set<string>(), fromResume = new Set<string>();
  for (const person of people) {
    for (const skill of person.skills) have.add(skill);
    for (const skill of person.resumeSkills) if (!person.skills.has(skill)) fromResume.add(skill);
  }
  for (const skill of fromResume) have.add(skill);
  const matched = item.skills.required.filter(skill => have.has(skill)), missing = item.skills.required.filter(skill => !have.has(skill));
  const nice = item.skills.nice.filter(skill => have.has(skill));
  const skillPoints = item.skills.required.length ? 50 * matched.length / item.skills.required.length : 35;
  const nicePoints = item.skills.nice.length ? 15 * nice.length / item.skills.nice.length : 0;
  const openTasks = people.reduce((sum, person) => sum + person.openTasks, 0) / people.length;
  const workloadPoints = openTasks === 0 ? 15 : openTasks <= 2 ? 8 : 0;
  const timePoints = dates.endUnknown ? 8 : dates.shortened ? 4 : 10;
  const varietyPoints = 10 * (1 - usage / item.maxPerBatch);

  const reasons: string[] = [];
  if (item.skills.required.length) reasons.push(matched.length ? `Matches ${list(matched, names)} (${matched.length} of ${item.skills.required.length} required)` : `None of the required skills (${list(item.skills.required, names)})`);
  const resumeHits = [...matched, ...nice].filter(skill => fromResume.has(skill));
  if (resumeHits.length) reasons.push(`${list(resumeHits, names)} from resume`);
  if (nice.length) reasons.push(`Also ${list(nice, names)}`);
  if (missing.length && matched.length) reasons.push(`Missing ${list(missing, names)}`);
  reasons.push(people.length > 1 ? `${Math.round(openTasks * 10) / 10} open tasks on average` : `${openTasks} open ${openTasks === 1 ? "task" : "tasks"}`);
  reasons.push(dates.endUnknown ? "End date unknown" : dates.shortened ? `Shortened to fit ${dates.daysLeft} days left` : `Fits ${dates.daysLeft} days left`);
  reasons.push(`Used ${usage} of ${item.maxPerBatch} this batch`);
  return { libraryId: item.id, title: item.title, score: Math.round(skillPoints + nicePoints + workloadPoints + timePoints + varietyPoints), reasons, dates, usage };
}

/**
 * Whether automation should find this intern a project now: a real account, started, not on leave,
 * not at a final warning or waiting for a pause decision, and with no unfinished project.
 */
export function needsWork(person: Person, today: string) {
  if (person.test || person.hasActiveProject) return false;
  if (person.startOn && person.startOn > today) return false;
  const standing = person.standing;
  if (standing?.excusedUntil && standing.excusedUntil >= today) return false;
  return !(standing && (standing.level >= 3 || standing.pauseRecommended));
}

const isMatch = (value: Match | Ineligible): value is Match => "score" in value;
const usageKey = (libraryId: string, batch: string) => `${libraryId}::${batch}`;

export type SoloSuggestion = { person: Person; suggestion: Match | null; alternatives: Match[]; noMatch: string | null };
export type TeamSuggestion = { team: TeamTarget; suggestion: Match | null; alternatives: Match[]; noMatch: string | null };

/**
 * One suggestion per intern (plus up to three alternatives). Interns with the fewest options pick
 * first, and each project is offered no more than its batch allowance, so a batch's suggestions can
 * be approved together. Deterministic for the same inputs.
 */
export function suggestSolo(people: Person[], items: Item[], usage: Map<string, number>, today: string, names: Names): SoloSuggestion[] {
  const solo = items.filter(item => item.mode === "solo");
  const ranked = people.map(person => {
    const results = solo.filter(item => !person.dismissed.has(item.id)).map(item => score([person], item, usage.get(usageKey(item.id, person.batch)) ?? 0, today, names));
    const matches = results.filter(isMatch).sort((a, b) => b.score - a.score || a.title.localeCompare(b.title) || a.libraryId.localeCompare(b.libraryId));
    const reasons = results.filter((result): result is Ineligible => !isMatch(result)).map(result => result.why);
    return { person, matches, noMatch: matches.length ? null : solo.length ? mostCommon(reasons) ?? "No suitable project." : "The library has no approved solo projects yet." };
  });
  const remaining = new Map<string, number>();
  const room = (match: Match, batch: string) => {
    const key = usageKey(match.libraryId, batch);
    if (!remaining.has(key)) remaining.set(key, solo.find(item => item.id === match.libraryId)!.maxPerBatch - (usage.get(key) ?? 0));
    return remaining.get(key)!;
  };
  const order = [...ranked].sort((a, b) => a.matches.length - b.matches.length || String(a.person.startOn ?? "").localeCompare(String(b.person.startOn ?? "")) || a.person.applicationId.localeCompare(b.person.applicationId));
  const chosen = new Map<string, Match | null>();
  for (const entry of order) {
    const pick = entry.matches.find(match => room(match, entry.person.batch) > 0) ?? null;
    if (pick) remaining.set(usageKey(pick.libraryId, entry.person.batch), room(pick, entry.person.batch) - 1);
    chosen.set(entry.person.applicationId, pick);
  }
  return ranked.map(entry => {
    const suggestion = chosen.get(entry.person.applicationId) ?? null;
    return {
      person: entry.person, suggestion,
      alternatives: entry.matches.filter(match => match.libraryId !== suggestion?.libraryId).slice(0, 3),
      noMatch: suggestion ? null : entry.noMatch ?? "Every suitable project is used up for this batch.",
    };
  });
}

/** One suggestion per team: only projects for teams, whose role covers every member and whose size fits. */
export function suggestTeams(teams: TeamTarget[], items: Item[], usage: Map<string, number>, today: string, names: Names): TeamSuggestion[] {
  const teamItems = items.filter(item => item.mode === "team");
  return teams.map(team => {
    const results = teamItems.filter(item => !team.dismissed.has(item.id)).map(item => {
      if (team.members.length < item.teamSize.min || team.members.length > item.teamSize.max) return { libraryId: item.id, why: `Needs a team of ${item.teamSize.min}–${item.teamSize.max}.` } as Ineligible;
      if (new Set(team.members.map(member => member.test)).size > 1) return { libraryId: item.id, why: "The team mixes test and real accounts." } as Ineligible;
      return score(team.members, item, usage.get(usageKey(item.id, team.batch)) ?? 0, today, names);
    });
    const matches = results.filter(isMatch).sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
    const reasons = results.filter((result): result is Ineligible => !isMatch(result)).map(result => result.why);
    return {
      team, suggestion: matches[0] ?? null, alternatives: matches.slice(1, 4),
      noMatch: matches.length ? null : teamItems.length ? mostCommon(reasons) ?? "No suitable project." : "The library has no approved team projects yet.",
    };
  });
}

/** Re-checks one chosen pairing at approval time (things may have changed since the suggestion). */
export function checkPair(people: Person[], item: Item, usage: number, today: string, names: Names): Match | Ineligible {
  if (people.length > 1 && (people.length < item.teamSize.min || people.length > item.teamSize.max)) return { libraryId: item.id, why: `Needs a team of ${item.teamSize.min}–${item.teamSize.max}.` };
  if (people.length === 1 && item.mode !== "solo") return { libraryId: item.id, why: "This is a team project." };
  if (people.length > 1 && item.mode !== "team") return { libraryId: item.id, why: "This is a solo project." };
  return score(people, item, usage, today, names);
}
export { isMatch, usageKey };

function mostCommon(values: string[]) {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}
