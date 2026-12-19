// The batch welcome card (Offers → Follow-ups → Welcome & first session) for the database-free preview
// (scripts/dev/mock-intern-backend.mjs). The real module runs on an in-memory store and reads the Offers
// mock's people, so the audience, the one-time lock, leaving people out, "Send to new people", moving the
// session and the preview behave as on the real service. Zoom is a stand-in company account
// (zoom-host@example.com): meetings and personal links are made up, and "Start as host" opens a page that
// says so. Nothing is emailed: queued emails show as sent a few seconds later, except the third person's
// first email, which fails, so "Send again" can be tried. Everything resets when the mock restarts.
import crypto from "node:crypto";
import { createBatchWelcome } from "../../backend/realtime-server/src/modules/lifecycle/batch-welcome.ts";
import { createInternshipMailer } from "../../backend/realtime-server/src/infrastructure/email/mailer.ts";
import { emailDefinition } from "../../backend/realtime-server/src/modules/email-templates/automated-templates.ts";
import { createMemoryDb } from "../../backend/realtime-server/tests/unit/memory-mongo.ts";

const METHODS = ["batchWelcome.status", "batchWelcome.preview", "batchWelcome.test", "batchWelcome.send", "batchWelcome.sendNewcomers", "batchWelcome.retry", "batchWelcome.move", "batchWelcome.hostLink"];
const transact = async (_key, _actor, _input, run) => run(undefined);

/** `records(params)`: the applications and offers behind a request (real or Test mode), as the Offers mock has them. */
export function createBatchWelcomeMock({ records }) {
  const store = createMemoryDb();
  const collection = (name) => store.collection(name);
  const outbox = collection("outbox");
  store.seed("settings", [{ _id: "standups", hostEmail: "zoom-host@example.com" }]);
  const meetings = new Map();
  let nextMeeting = 93000000001;
  const zoom = {
    createMeeting: async (hostEmail, body) => { const id = nextMeeting++; meetings.set(String(id), { id, host_email: hostEmail, ...body }); return { id }; },
    updateMeeting: async (id, patch) => { Object.assign(meetings.get(String(id)) || {}, patch); },
    deleteMeeting: async (id) => { meetings.delete(String(id)); },
    getMeeting: async (id) => ({ ...meetings.get(String(id)), start_url: `http://localhost:3103/?zoom=start-as-host-preview&meeting=${id}` }),
    addRegistrant: async (id, person) => ({ registrant_id: `R-${person.email}`, join_url: `https://example.zoom.us/w/${id}?tk=${encodeURIComponent(person.email)}` }),
  };
  let failedOnce = false, queuedCount = 0;
  const module = createBatchWelcome({
    collection, transact, zoom, linkKey: crypto.randomBytes(32),
    enqueue: async (payload) => {
      const row = { _id: `MAIL-${crypto.randomUUID()}`, type: "applicantStatus", payload, status: "pending", attempts: 0, createdAt: new Date(), nextAttemptAt: new Date() };
      outbox.rows.push(row);
      const fails = !payload.testTo && !failedOnce && ++queuedCount === 3;
      if (fails) failedOnce = true;
      setTimeout(() => Object.assign(row, fails ? { status: "failed", attempts: 6, lastError: "550 Mailbox unavailable (preview)" } : { status: "sent", attempts: 1, sentAt: new Date() }), 3500);
    },
    render: async ({ applicationId, welcome }) => {
      const app = collection("applications").rows.find((row) => row._id === applicationId), offer = collection("offers").rows.find((row) => row.applicationId === applicationId);
      const { subject, html, text } = createInternshipMailer("").renderAutomated("batch-welcome", { name: app?.name || "Alex Kumar", programName: offer?.program || app?.program || "Software Engineer Intern", portalUrl: "http://localhost:3000/intern/portal", schedule: offer, welcome }, emailDefinition("batch-welcome"));
      return { subject, html, text };
    },
  });
  /** The people as they are now: replaced before every request, like reading the live database. */
  function sync(params) {
    const { applications, offers } = records(params);
    for (const [name, rows] of [["applications", applications], ["offers", offers]]) collection(name).rows.splice(0, Infinity, ...rows);
  }
  return {
    /** When each batch's welcome went out (real people), for Settings → Batches. */
    sentDates: () => Object.fromEntries(collection("batch_welcomes").rows.filter((row) => row.scope === "real").map((row) => [row.batch, row.sentAt])),
    requests: Object.fromEntries(METHODS.map((method) => [method, async (params = {}, actor) => {
      sync(params);
      return module.execute(method, params, actor, `mock-welcome-${crypto.randomUUID().replaceAll("-", "")}`);
    }])),
  };
}
