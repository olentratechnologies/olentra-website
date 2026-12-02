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
