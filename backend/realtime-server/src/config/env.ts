const warnedLegacyVariables = new Set<string>();

export type RealtimeEnvironment = {
  port: number;
  host: string;
  allowedOrigins: string[];
  presenceBroadcastIntervalMs: number;
  presenceLog: boolean;
  siteOrigin: string;
  mongodbUri?: string;
  jwtSecret?: string;
  /** Private loopback port for the AI agent API (`/agent/v1`); null keeps it off (the default). */
  agentApiPort: number | null;
  /** Private loopback port for the staff API (`/staff/v1`); null keeps it off (the default). */
  staffApiPort: number | null;
};

export type InternshipEnvironment = RealtimeEnvironment & {
  mongodbUri: string;
};

function readEnvironmentValue(
  source: NodeJS.ProcessEnv,
  canonical: string,
  deprecated: string[],
): string | undefined {
  const value = source[canonical];
  if (value) return value;

  for (const name of deprecated) {
    const previous = source[name];
    if (!previous) continue;
    if (!warnedLegacyVariables.has(name)) {
      warnedLegacyVariables.add(name);
      console.warn(`[deprecated-env] ${name} is deprecated; use ${canonical}.`);
    }
    return previous;
  }
  return undefined;
}

/**
 * Reads an internship-scoped variable using its canonical name first.
 * This generic helper is retained for scripts and application compatibility.
 */
export function internshipEnv(canonical: string, legacy: string, ...additionalLegacy: string[]): string | undefined {
  return readEnvironmentValue(process.env, canonical, [legacy, ...additionalLegacy]);
}

function integerValue(value: string | undefined, variable: string, fallback: number, minimum: number, maximum: number): number {
  const port = Number(value || fallback);
  if (!Number.isInteger(port) || port < minimum || port > maximum) throw new Error(`${variable} must be an integer from ${minimum} to ${maximum}.`);
  return port;
}

function portValue(value: string | undefined, variable: string, fallback: number): number {
  return integerValue(value, variable, fallback, 0, 65535);
}

function booleanValue(value: string | undefined, fallback: boolean): boolean {
  if (!value) return fallback;
  return /^(1|true|yes|on)$/i.test(value.trim());
}

/**
 * Loads the unified realtime process configuration. MongoDB is optional here
 * so presence can bind and remain available while internship initialization
 * retries in the background.
 */
export function readRealtimeEnvironment(env: NodeJS.ProcessEnv = process.env): RealtimeEnvironment {
  const value = (canonical: string, ...deprecated: string[]) => readEnvironmentValue(env, canonical, deprecated);
  const port = portValue(value("REALTIME_PORT", "INTERNSHIP_PORT", "INTERN_PORT", "PORT"), "REALTIME_PORT", 3003);
  const origins = (value("REALTIME_ALLOWED_ORIGINS", "INTERNSHIP_ALLOWED_ORIGINS", "INTERN_ALLOWED_ORIGINS", "ALLOWED_ORIGINS") || "http://localhost:3000,http://127.0.0.1:3000")
    .split(",").map(item => item.trim()).filter(Boolean);
  const mongodbUri = value("INTERNSHIP_MONGODB_URI", "MONGODB_URI", "MONGODB");
  const jwtSecret = value("INTERNSHIP_JWT_SECRET", "INTERN_JWT_SECRET");
  if (env.NODE_ENV === "production" && mongodbUri && !jwtSecret) throw new Error("Set INTERNSHIP_JWT_SECRET to at least 32 random bytes in production.");

  return {
    port,
    host: value("REALTIME_HOST", "INTERNSHIP_HOST", "INTERN_HOST", "HOST") || "0.0.0.0",
    allowedOrigins: origins,
    presenceBroadcastIntervalMs: integerValue(value("PRESENCE_BROADCAST_INTERVAL_MS"), "PRESENCE_BROADCAST_INTERVAL_MS", 100, 1, 600000),
    presenceLog: booleanValue(value("PRESENCE_LOG"), false),
    siteOrigin: value("INTERNSHIP_SITE_ORIGIN", "INTERN_SITE_ORIGIN", "SITE_ORIGIN") || "http://localhost:3000",
    mongodbUri,
    jwtSecret,
    agentApiPort: agentApiPort(env),
    staffApiPort: staffApiPort(env),
  };
}

/**
 * The agent API listens on its own loopback-only port, separate from the public one, so
 * nothing that reaches the public port (Caddy, browsers) can ever reach it. Unset means off.
 */
export function agentApiPort(env: NodeJS.ProcessEnv = process.env): number | null {
  const value = env.AGENT_API_PORT?.trim();
  if (!value || /^(0|off|false|no)$/i.test(value)) return null;
  return integerValue(value, "AGENT_API_PORT", 0, 1, 65535);
}

/**
 * The staff API (`/staff/v1`, docs/admin-mcp-server.md) has its own loopback-only port as well.
 * Unlike AGENT_API_PORT, a value that cannot be used never stops the server: the staff API stays
 * off and staffApiPortProblem says why, so a mistake in this optional setting costs nothing else.
 */
function readStaffApiPort(env: NodeJS.ProcessEnv): { port: number | null; problem: string | null } {
  const value = env.STAFF_API_PORT?.trim();
  if (!value || /^(0|off|false|no)$/i.test(value)) return { port: null, problem: null };
  const port = /^\d{1,5}$/.test(value) ? Number(value) : 0;
  if (port < 1 || port > 65535) return { port: null, problem: "STAFF_API_PORT is not a port. Set it to a whole number from 1 to 65535, or remove it. The staff API stays off." };
  // A shared port has to be caught here, not when the listener opens: on macOS a loopback listener
  // can open a port the public listener already holds, and would then take its local traffic.
  const realtimePort = Number(readEnvironmentValue(env, "REALTIME_PORT", ["INTERNSHIP_PORT", "INTERN_PORT", "PORT"]) || 3003);
  if (port === realtimePort) return { port: null, problem: `STAFF_API_PORT is ${port}, the port the realtime server itself listens on. Give the staff API a port of its own; until then it stays off.` };
  if (port === Number(env.AGENT_API_PORT?.trim())) return { port: null, problem: `STAFF_API_PORT is ${port}, the same as AGENT_API_PORT. Give the staff API a port of its own; until then it stays off.` };
  return { port, problem: null };
}

/** The staff API's own loopback port. Unset, not a port, or equal to another listener's port means off. */
export function staffApiPort(env: NodeJS.ProcessEnv = process.env): number | null {
  return readStaffApiPort(env).port;
}

/** A sentence for the start-up log when STAFF_API_PORT was given but cannot be used; otherwise null. */
export function staffApiPortProblem(env: NodeJS.ProcessEnv = process.env): string | null {
  return readStaffApiPort(env).problem;
}

/** Returns the strict configuration used by legacy internship-only commands. */
export function readInternshipEnvironment(env: NodeJS.ProcessEnv = process.env): InternshipEnvironment {
  const environment = readRealtimeEnvironment(env);
  if (!environment.mongodbUri) throw new Error("Set INTERNSHIP_MONGODB_URI in the realtime-server environment.");
  if (env.NODE_ENV === "production" && !environment.jwtSecret) throw new Error("Set INTERNSHIP_JWT_SECRET to at least 32 random bytes in production.");
  return { ...environment, mongodbUri: environment.mongodbUri };
}

/** Returns the runtime database URI using the service-scoped name first. */
export function internshipMongoUri(): string | undefined {
  return internshipEnv("INTERNSHIP_MONGODB_URI", "MONGODB_URI", "MONGODB");
}

/**
 * Integration tests and benchmarks must opt into an explicitly isolated URI.
 * They intentionally never fall back to the runtime database settings.
 */
export function internshipTestMongoUri(): string | undefined {
  return internshipEnv("INTERNSHIP_TEST_MONGODB_URI", "INTERN_TEST_MONGODB_URI");
}

/**
 * Background jobs (sending queued emails, reminders, clean-up, GitHub invites, AI review) run only on
 * production servers unless REALTIME_BACKGROUND_JOBS says otherwise. A developer machine connected to
 * the shared database would otherwise compete for the email queue and send links to its own origin,
 * such as http://localhost:3000.
 */
export function backgroundJobsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const setting = (env.REALTIME_BACKGROUND_JOBS || "").trim().toLowerCase();
  if (/^(1|true|yes|on)$/.test(setting)) return true;
  if (/^(0|false|no|off)$/.test(setting)) return false;
  return env.NODE_ENV === "production";
}

/** A production server must never put localhost links into emails. */
export function siteOriginProblem(siteOrigin: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.NODE_ENV !== "production") return null;
  let host = "";
  try { host = new URL(siteOrigin).hostname; } catch { return `INTERNSHIP_SITE_ORIGIN is not a valid URL: ${siteOrigin}`; }
  return /^(localhost|127\.|0\.0\.0\.0|\[::1\])/.test(host) ? `INTERNSHIP_SITE_ORIGIN points to ${siteOrigin}; emails would contain links that only work on this machine.` : null;
}

/**
 * Whether applicant email domains are checked in DNS before an application is saved.
 * On in production; EMAIL_DOMAIN_CHECK turns it on or off anywhere.
 */
export function emailDomainCheckEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const setting = (env.EMAIL_DOMAIN_CHECK || "").trim().toLowerCase();
  if (/^(1|true|yes|on)$/.test(setting)) return true;
  if (/^(0|false|no|off)$/.test(setting)) return false;
  return env.NODE_ENV === "production";
}
