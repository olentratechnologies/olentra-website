import { ALL_BATCHES, parseBatch } from "./batch-scope.mjs";

/**
 * The staff snapshot (Overview, Analytics) narrowed to one batch and schedule, the way every other
 * page is. Each row says which batch and schedule it belongs to (`batch`, `schedule`; the server
 * stamps them on offers, tasks and the rest); interns fall back to their own batch, applications to
 * theirs. A row that can't say is left out of a narrowed view rather than shown in the wrong one.
 * The analytics totals aren't worked out here: they come from the server (`insights.staff`).
 */
const PER_PERSON = ["interns", "offers", "onboarding", "tasks", "submissions", "certificates", "interviews"];
const list = (value) => (Array.isArray(value) ? value : []);

export function isNarrowed({ batch, schedule } = {}) {
  const name = parseBatch(batch);
  return Boolean(name && name !== ALL_BATCHES) || schedule === "full_time" || schedule === "part_time";
}

export function scopeSnapshot(data = {}, { batch, schedule } = {}) {
  if (!isNarrowed({ batch, schedule })) return data;
  const wantedBatch = parseBatch(batch) && parseBatch(batch) !== ALL_BATCHES ? parseBatch(batch) : null;
  const wantedSchedule = schedule === "full_time" || schedule === "part_time" ? schedule : null;
  // What we know about each person, from the rows that carry it.
  const people = new Map();
  const learn = (applicationId, row) => {
    if (!applicationId) return;
    const known = people.get(applicationId) || {};
    people.set(applicationId, { batch: known.batch || row.batch || "", schedule: known.schedule || row.schedule || row.scheduleId || "" });
  };
  // An intern's own batch wins (admins can move interns), so interns are read first.
  for (const intern of list(data.interns)) learn(intern.applicationId, { ...intern, schedule: intern.schedule || intern.application?.schedule });
  for (const application of list(data.applications)) learn(application.id, application);
  for (const name of PER_PERSON) for (const row of list(data[name])) learn(row.applicationId, row);
  const fits = (applicationId) => {
    const person = people.get(applicationId);
    if (!person) return false;
    return (!wantedBatch || person.batch === wantedBatch) && (!wantedSchedule || person.schedule === wantedSchedule);
  };
  const next = { ...data, applications: list(data.applications).filter((row) => fits(row.id)) };
  for (const name of PER_PERSON) next[name] = list(data[name]).filter((row) => fits(row.applicationId));
  // A project belongs to the view when someone in it does.
  next.projects = list(data.projects).filter((project) => list(project.team).some(fits));
  return next;
}
