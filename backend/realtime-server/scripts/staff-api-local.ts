/**
 * Serves only the staff API (`/staff/v1`, docs/admin-mcp-server.md) so the admin MCP server can be
 * tried on a developer machine without starting the realtime server:
 *
 *   bun scripts/staff-api-local.ts
 *
 * It listens on 127.0.0.1 only, on STAFF_API_PORT or 3014, and needs INTERNSHIP_MONGODB_URI. It is
 * not the server: it never runs the domain's start-up routine (its `initialize`), so there is no
 * seeding, no backfill, no index build and no background job. GitHub, Slack, Zoom, Quidlo and the
 * portal assistant are switched off as well, so the few answers that say whether one of them is
 * connected say "no" here. It refuses to run in production, where the realtime server serves the
 * staff API itself once STAFF_API_PORT is set.
 */
import { connectInternDatabase, createInternshipDomain } from "../src/app/command-dispatcher";
import { internshipMongoUri, staffApiPort, staffApiPortProblem } from "../src/config/env";
import { logger } from "../src/infrastructure/observability/logger";
import { STAFF_API_PREFIX, createStaffRoutes } from "../src/interfaces/http/staff.routes";
import { STAFF_API_LIMITS, createStaffApi } from "../src/modules/staff-access/staff-api";
import { createStaffKeys } from "../src/modules/staff-access/staff-keys";

/** Where this script listens. The staff API trusts that only programs on this machine can reach it. */
const HOST = "127.0.0.1";

function fail(message: string): never {
  console.error(`[staff-api-local] ${message}`);
  process.exit(1);
}
/** A database error can repeat the connection string, so it is hidden before anything is printed, and so is the sign-in part of any other address. */
const reason = (error: unknown) => String((error as Error | null)?.message || error).replace(/mongodb(\+srv)?:\/\/\S+/gi, "mongodb://[hidden]").replace(/\/\/[^/\s]*@/g, "//");

if (process.env.NODE_ENV === "production") fail("This script is for local testing only. On a server, set STAFF_API_PORT for the realtime server instead.");
// Checked even though the address is fixed above, so a later edit cannot quietly put the staff API on the network.
if (!/^127(\.\d{1,3}){3}$/.test(HOST)) fail(`${HOST} is not a loopback address. The staff API may only listen on this machine (127.0.0.1).`);

// The same rules as the server's own setting, with 3014 when nothing is set.
const chosen = process.env.STAFF_API_PORT?.trim();
const settings = { ...process.env, STAFF_API_PORT: chosen || "3014" };
const port = staffApiPort(settings);
if (!port && !chosen) fail("Port 3014, the one used when STAFF_API_PORT is not set, belongs to another listener in these settings. Set STAFF_API_PORT to a free port.");
if (!port) fail(staffApiPortProblem(settings) || "STAFF_API_PORT is switched off. Remove it to use port 3014, or set another port.");

const uri = internshipMongoUri();
if (!uri) fail("Set INTERNSHIP_MONGODB_URI (Bun reads the .env file in backend/realtime-server).");

const connection = await connectInternDatabase(uri).catch(error => fail(`Could not connect to the database: ${reason(error)}`));
console.info(`[staff-api-local] This reads the database named ${connection.db.databaseName}. It never runs start-up seeding.`);

// The start-up routines (the domain's `initialize` and the sign-in service's) are left out on purpose: they run
// every seed, backfill and index build against this database. The staff API only reads, and notes when a key was last used.
// Every outside service is switched off too. No read in the staff API's table calls one; built this way, nothing here could.
const domain = createInternshipDomain({ ...connection, github: null, quidlo: null, slack: null, zoom: { client: null, webhookSecret: null, linkKey: null }, assistantModel: null, assistantSpeech: null });
const staffKeys = createStaffKeys(domain);
const staffApi = createStaffApi({ account: domain.account, execute: domain.execute, collection: domain.collection, logger });
const staffRoutes = createStaffRoutes({ resolveKey: staffKeys.resolve, api: staffApi, port, logger });

function listen(on: number) {
  try {
    return Bun.serve({ port: on, hostname: HOST, idleTimeout: 60, maxRequestBodySize: STAFF_API_LIMITS.maxBodyBytes + 16 * 1024, fetch: request => staffRoutes.handle(request) });
  } catch (error) {
    console.error(`[staff-api-local] Could not listen on ${HOST}:${on} (${reason(error)}). Stop whatever uses that port, or set STAFF_API_PORT to another one.`);
    return null;
  }
}
const server = listen(port);
if (!server) {
  await connection.client.close();
  process.exit(1);
}
console.info(`[staff-api-local] The staff API is at http://${HOST}:${port}${STAFF_API_PREFIX} (send a staff key: Authorization: Bearer osk_…). Press Ctrl-C to stop.`);

let closing: Promise<void> | undefined;
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => {
  closing ||= (async () => {
    await server.stop(true);
    await connection.client.close();
    console.info("[staff-api-local] Stopped. The database connection is closed.");
  })().catch(error => {
    console.error(`[staff-api-local] Stopping failed: ${reason(error)}`);
    process.exitCode = 1;
  }).finally(() => process.exit());
});
