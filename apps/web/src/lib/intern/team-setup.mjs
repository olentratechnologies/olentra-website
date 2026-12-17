/** Deals teams out to mentors in turn, so each mentors about the same number. Keyed like `rows`. */
export function spreadMentors(rows, mentors) {
  return mentors.length ? Object.fromEntries(rows.map((row, index) => [row.key, mentors[index % mentors.length].id])) : {};
}

/**
 * The teams to create from the preview, with each one's mentor, project and standup. Interns working
 * alone become a team of one named after them; two with the same name are told apart by a number.
 * Without `extras` (staff who can't assign mentors) only the teams themselves are created.
 */
export function buildTeams(plan, extras = null) {
  const chosen = (key) => ({
    ...(extras?.mentors?.[key] ? { mentorId: extras.mentors[key] } : {}),
    ...(extras?.project?.[key] ? { projectId: extras.project[key] } : {}),
    ...(extras?.standups?.[key] ? { standup: extras.standups[key] } : {}),
  });
  const teams = plan.teams.filter((team) => team.members.length).map((team) => ({ name: team.name.trim(), members: team.members.map((person) => person.id), ...chosen(`team-${team.key}`) }));
  if (!extras?.alone) return teams;
  const used = new Set(teams.map((team) => team.name.toLowerCase()));
  for (const person of plan.individuals) {
    const base = (String(person.name || "").trim() || "Intern").slice(0, 74);
    let name = base;
    for (let number = 2; used.has(name.toLowerCase()); number++) name = `${base} (${number})`;
    used.add(name.toLowerCase());
    teams.push({ name, members: [person.id], solo: true, ...chosen(`solo-${person.id}`) });
  }
  return teams;
}
