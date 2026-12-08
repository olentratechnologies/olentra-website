// The intern handbook for the database-free preview (scripts/dev/mock-intern-backend.mjs): the real
// handbooks module on an in-memory store, so lists, tracking, versions, reminders and every check are
// the real service's. Seeded with synthetic interns (example.com) and two published handbooks (one
// only for part-time interns, one draft), then some reads and acknowledgements made through the
// module's own intern calls. Requests run as the signed-in preview account; nothing is emailed.
import { createHandbooks } from "../../backend/realtime-server/src/modules/handbooks/handbooks.ts";
import { createMemoryDb } from "../../backend/realtime-server/tests/unit/memory-mongo.ts";

const BODY = `# Welcome to Olentra\n\nThis handbook explains how the internship works.\n\n## Working hours\nFull-time interns work 9:30–6:30 IST; part-time interns agree their hours with their mentor.\n\n## Communication\nUse Slack for daily updates and email for anything formal.\n\n## Your work\nCommit to your project repository every working day, and submit tasks before their due date.\n\n## Leave\nTell your mentor at least a day ahead.\n`;
const PEOPLE = [
  ["anika", "Anika Rao", "full_time", "Active"], ["bharat", "Bharat Iyer", "full_time", "Active"], ["chaya", "Chaya Menon", "part_time", "Active"],
  ["deepak", "Deepak Nair", "part_time", "Active"], ["esha", "Esha Kapoor", "full_time", "Active"], ["farid", "Farid Khan", "part_time", "Completed"],
  ["gauri", "Gauri Shah", "full_time", "Active"], ["harsh", "Harsh Verma", "part_time", "Active"],
];

export function createHandbooksMock() {
  const memory = createMemoryDb();
  const collection = (name) => memory.collection(name);
  const module = createHandbooks({ collection, transact: async (_key, _actor, _input, run) => run({}), enqueue: async () => {} });
  const admin = { id: "STAFF-MOCK-ADMIN", role: "company", name: "Preview Admin", email: "admin@example.com", staffRole: "admin", permissions: [], sessionVersion: 1 };
  const id = (key) => `OL-MOCK-HB-${key.toUpperCase()}`;
  memory.seed("applications", PEOPLE.map(([key, name, schedule]) => ({ _id: id(key), name, email: `${key}@example.com`, schedule, status: "Joined", program: "Software Engineer Intern", programId: "software-engineer", batch: "Batch 2" })));
  memory.seed("interns", PEOPLE.map(([key, , , status], index) => ({ _id: `INT-${id(key)}`, applicationId: id(key), status, batch: index % 3 === 0 ? "Batch 1" : "Batch 2" })));
  let seq = 0;
  const key = () => `mock-hb-${String(++seq).padStart(6, "0")}`;
  const intern = (k) => ({ id: `U-${id(k)}`, role: "intern", name: PEOPLE.find((row) => row[0] === k)[1], email: `${k}@example.com`, applicationId: id(k), sessionVersion: 1 });
  const ready = (async () => {
    const main = await module.execute("handbook.save", { title: "Intern handbook", summary: "How the internship works: hours, communication, work and leave.", body: BODY, audience: {}, requireAck: true, lockWork: false }, admin, key());
    await module.execute("handbook.publish", { id: main.id, important: true, changeNote: "First version." }, admin, key());
    const partTime = await module.execute("handbook.save", { title: "Part-time working guide", summary: "Hours and check-ins for part-time interns.", body: "# Part-time interns\n\nAgree 4 hours a day with your mentor.\n", audience: { schedules: ["part_time"] }, requireAck: true }, admin, key());
    await module.execute("handbook.publish", { id: partTime.id, important: false, changeNote: "" }, admin, key());
    await module.execute("handbook.save", { title: "Security basics (draft)", summary: "Passwords, devices and data.", body: "# Security\n\nDraft.\n", audience: {}, requireAck: false }, admin, key());
    // Some interns read and acknowledged, some opened it, some haven't started.
    for (const k of ["anika", "bharat", "chaya"]) {
      await module.execute("handbook.read", { id: main.id, version: 1, end: true }, intern(k), key());
      await module.execute("handbook.acknowledge", { id: main.id, version: 1, agree: true, name: intern(k).name }, intern(k), key());
    }
    await module.execute("handbook.read", { id: main.id, version: 1 }, intern("deepak"), key());
    await module.execute("handbook.read", { id: main.id, version: 1, end: true }, intern("esha"), key());
    await module.execute("handbook.read", { id: partTime.id, version: 1, end: true }, intern("chaya"), key());
  })();
  return {
    ready,
    /** One `handbook.*` request as the signed-in preview account (the module checks the role itself). */
    execute: async (method, params, actor) => { await ready; return module.execute(method, params, actor, key()); },
  };
}
