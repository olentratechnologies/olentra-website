#!/usr/bin/env bun
// A stand-in for the internship service, for previewing the careers pages without a database.
// It answers only what an anonymous visitor's browser asks for: the role catalog, the public
// snapshot and "you are not signed in". Role content comes from the repo itself, nothing is
// stored, and nothing reaches the real service. Start the website against it with the
// `olentra-web-preview` entry in .claude/launch.json (this is `olentra-mock-backend`).
//
//   bun scripts/dev/mock-intern-backend.mjs               four roles, applications open
//   MOCK_ROLES=1 bun scripts/dev/mock-intern-backend.mjs  only Software Engineer Intern
//   MOCK_OPEN=0 bun scripts/dev/mock-intern-backend.mjs   the deadline has passed
// While it runs, http://127.0.0.1:3103/__mock?roles=1&open=0 switches the same two things
// (the website keeps the role catalog for up to a minute, so a role-count change takes that long).
// __mock?insightsRoles=14 makes the "Internship insights" panel list that many roles (made-up
// extra ones after the real four), to check how it copes with many roles. The numbers are samples.
import { DEFAULT_ROLE_ID, softwareEngineerContent } from "../../backend/realtime-server/src/modules/programs/default-content.mjs";
import { launchpadRoles } from "../../backend/realtime-server/src/modules/programs/launchpad-roles.mjs";
import { normalizeRoleContent } from "../../backend/realtime-server/src/modules/programs/role-content.mjs";
import { defaultCareersContent } from "../../backend/realtime-server/src/modules/programs/careers-content.mjs";
import { INTERNSHIP_OPPORTUNITIES } from "../../backend/realtime-server/src/modules/programs/opportunities.mjs";
import { durationLabel } from "../../backend/realtime-server/src/modules/programs/schedule.mjs";

const port = Number(process.env.MOCK_PORT || 3103);
const clampRoles = (value) => Math.min(4, Math.max(0, Math.trunc(Number(value)) || 0));
let roleCount = clampRoles(process.env.MOCK_ROLES ?? 4);
let open = process.env.MOCK_OPEN !== "0";
const DAY = 86_400_000;
const SHARED_DURATION = "1 calendar month";

const startedAt = new Date().toISOString();
const allRoles = [
  { id: DEFAULT_ROLE_ID, content: softwareEngineerContent(), terms: { durationSpec: null, schedules: [] } },
  ...launchpadRoles(),
].map((role, order) => ({
  id: role.id, slug: role.id, order, enabled: true, fee: 0, stipend: 0, revision: 1, publishedAt: startedAt,
  content: normalizeRoleContent(role.content),
  durationSpec: role.terms.durationSpec,
  duration: role.terms.durationSpec ? durationLabel(role.terms.durationSpec) : null,
  schedules: [...role.terms.schedules],
}));
const roles = () => allRoles.slice(0, roleCount);
let insightsRoles = null;

/** Made-up extra roles, only for the insights panel's many-roles check. */
const EXTRA_ROLES = [
  ["Data Analyst Intern", "#0891b2"], ["Product Design Intern", "#7c3aed"], ["Cloud & DevOps Intern", "#0f766e"], ["Cybersecurity Intern", "#b91c1c"],
  ["Human Resources Intern", "#c2410c"], ["Finance & Accounting Intern", "#4d7c0f"], ["Content Writing Intern", "#be185d"], ["Quality Assurance Intern", "#1d4ed8"],
  ["Machine Learning Intern", "#6d28d9"], ["Customer Success Intern", "#0e7490"], ["Legal & Compliance Intern", "#334155"], ["Mobile Developer Intern", "#15803d"],
];
const seeded = (text, salt) => { let hash = 2166136261; for (const char of `${text}:${salt}`) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619); return (hash >>> 0) / 4294967295; };

/** Sample public insights in the service's shape. Software Engineer gets most applications, as it does today. */
function insights() {
  const count = Math.max(0, Math.min(allRoles.length + EXTRA_ROLES.length, insightsRoles ?? roleCount));
  const listed = [
    ...allRoles.map((role) => ({ id: role.id, name: role.content.name, accent: role.content.accent })),
    ...EXTRA_ROLES.map(([name, accent]) => ({ id: name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/-$/, ""), name, accent })),
  ].slice(0, count);
  const now = new Date();
  const months = Array.from({ length: 12 }, (_, index) => {
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11 + index, 1));
    return { label: date.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" }), month: date.toISOString().slice(0, 7), applications: 0 };
  });
  const roleStats = {}, byProgram = {};
  const totals = { applied: 0, reviewed: 0, shortlisted: 0, selected: 0, onboarded: 0, certified: 0, projects: 9 };
  listed.forEach((role, index) => {
    const applied = index === 0 ? 180 : Math.round(3 + seeded(role.id, "applied") * (index < 4 ? 14 : 40));
    // Applications arrive over the last three months, most of them last month.
    const recentMonths = [Math.round(applied * 0.15), Math.round(applied * 0.7)];
    recentMonths.push(applied - recentMonths[0] - recentMonths[1]);
    months[9][role.id] = recentMonths[0]; months[10][role.id] = recentMonths[1]; months[11][role.id] = recentMonths[2];
    for (const month of months) { month[role.id] ??= 0; month.applications += month[role.id]; }
    const reviewed = Math.round(applied * 0.3), shortlisted = Math.round(applied * 0.28), selected = Math.round(applied * 0.27), onboarded = Math.round(applied * 0.14);
    roleStats[role.id] = { applied, thisMonth: recentMonths[2], lastMonth: recentMonths[1], stages: applied >= 10 ? { reviewed, shortlisted, selected, onboarded, certified: 0 } : null };
    byProgram[role.id] = applied;
    Object.assign(totals, { applied: totals.applied + applied, reviewed: totals.reviewed + reviewed, shortlisted: totals.shortlisted + shortlisted, selected: totals.selected + selected, onboarded: totals.onboarded + onboarded });
  });
  const people = ["Mekala P.", "Keerthana", "Anjan G.", "Veerakumar S.", "Rajesh M.", "Hariharan M.", "Ishika K.", "Ashwin G."];
  const recent = listed.length ? people.map((name, index) => ({ name, programId: listed[(index * 3) % listed.length].id, at: new Date(Date.now() - (index + 1) * 5.3 * 3_600_000).toISOString() })) : [];
  return {
    programs: listed, roleStats, totals, byProgram, months,
    thisMonth: months[11].applications, lastMonth: months[10].applications,
    topSkills: [["React", 24], ["Python", 19], ["Canva", 12], ["SEO", 9], ["Excel", 8], ["Figma", 6]].map(([name, count]) => ({ name, count })),
    recent, viewers: 3, updatedAt: new Date(Date.now() - 4 * 60_000).toISOString(),
  };
}

/** What the page shows a visitor: the program is on, everything is unpaid, and the deadline is two weeks away (or just passed). */
const settings = () => ({
  programEnabled: true, compensationMode: "free", programName: "Olentra Internship Program",
  applicationDeadline: new Date(Date.now() + (open ? 14 * DAY : -DAY)).toISOString(), duration: SHARED_DURATION, deadlineExtension: null,
});
const catalog = () => ({
  roles: roles().map(({ durationSpec, ...role }) => ({ ...role, name: role.content.name })),
  page: defaultCareersContent(), media: {}, settings: settings(), generatedAt: new Date().toISOString(),
});
const snapshot = () => ({
  account: null,
  data: {
    organization: { name: "Olentra", legalName: "Olentra Technologies Pvt. Ltd.", website: "/" },
    opportunities: { ...INTERNSHIP_OPPORTUNITIES, duration: SHARED_DURATION },
    programs: roles().map((role) => ({ id: role.id, name: role.content.name, fee: role.fee, stipend: role.stipend, enabled: role.enabled, status: "published", order: role.order, accent: role.content.accent, duration: role.duration, durationSpec: role.durationSpec, schedules: role.schedules })),
    settings: settings(),
  },
});

/** Answers to the WebSocket requests the careers page sends; anything else is "not available here". */
const requests = {
  "intern.snapshot": snapshot,
  "story.public": () => [],
  "insights.subscribe": insights,
  "insights.unsubscribe": () => ({ ok: true }),
};

function cors(request) {
  return {
    "Access-Control-Allow-Origin": request.headers.get("origin") || "*",
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": request.headers.get("access-control-request-headers") || "Content-Type",
    Vary: "Origin",
  };
}
const json = (request, body, status = 200) => Response.json(body, { status, headers: cors(request) });

Bun.serve({
  port,
  hostname: "127.0.0.1",
  fetch(request, server) {
    const { pathname } = new URL(request.url);
    // `/ws/intern` is the internship socket; `/ws` is visitor presence, which only needs to connect.
    if (pathname === "/ws/intern" || pathname === "/ws" || (pathname === "/" && request.headers.get("upgrade"))) return server.upgrade(request, { data: { intern: pathname === "/ws/intern" } }) ? undefined : new Response("Expected a WebSocket.", { status: 426 });
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(request) });
    if (request.method === "GET" && pathname === "/intern/public/catalog") return json(request, { ok: true, data: catalog() });
    // The intake window for the site-wide "applications extended" bar.
    if (request.method === "GET" && pathname === "/intern/public/window") return json(request, { ok: true, data: (({ programEnabled, applicationDeadline, deadlineExtension }) => ({ programEnabled, applicationDeadline, deadlineExtension }))(settings()) });
    if (request.method === "POST" && pathname === "/intern/auth/refresh") return json(request, { ok: false, error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } }, 401);
    if (request.method === "GET" && pathname === "/__mock") {
      const query = new URL(request.url).searchParams;
      if (query.has("roles")) roleCount = clampRoles(query.get("roles"));
      if (query.has("open")) open = query.get("open") !== "0";
      if (query.has("insightsRoles")) insightsRoles = Math.max(0, Math.trunc(Number(query.get("insightsRoles"))) || 0);
      // Tell connected pages to fetch the snapshot again, as the real service does after a change.
      server.publish("intern", JSON.stringify({ type: "event", event: "intern.changed" }));
      return json(request, { ok: true, mock: true, roles: roles().map((role) => role.id), open });
    }
    if (request.method === "GET" && pathname === "/") return json(request, { ok: true, mock: true, roles: roles().map((role) => role.id), open });
    return json(request, { ok: false, error: { code: "NOT_FOUND", message: "The preview service only serves the public careers pages." } }, 404);
  },
  websocket: {
    open(socket) { if (socket.data.intern) socket.subscribe("intern"); },
    message(socket, raw) {
      if (!socket.data.intern) return;
      let message;
      try { message = JSON.parse(String(raw)); } catch { return; }
      if (message?.type !== "request" || typeof message.id !== "string") return;
      const answer = requests[message.method];
      socket.send(JSON.stringify(answer
        ? { type: "response", id: message.id, ok: true, data: answer(message.params) }
        : { type: "response", id: message.id, ok: false, error: { code: "SERVICE_UNAVAILABLE", message: "Not available in the preview service." } }));
    },
  },
});

console.log(`Mock internship service on http://127.0.0.1:${port} — ${roleCount} role${roleCount === 1 ? "" : "s"}, applications ${open ? "open" : "closed"}.`);
