import { readdirSync } from "node:fs";
import { spawnBunTest } from "./bun-test.mjs";

function run(paths) {
  const result = spawnBunTest(paths);
  if (result.error) throw result.error;
  return result.status ?? 1;
}

// The unit pass includes tests/unit/test-runner-env.test.ts, which fails if Bun
// still loads .env files, so the integration pass below never starts unguarded.
const presenceIntegration = "tests/integration/presence-realtime.test.ts";
const unitStatus = run(["tests/unit", "tests/contract", presenceIntegration]);
if (unitStatus !== 0) process.exit(unitStatus);

if (!process.env.INTERNSHIP_TEST_MONGODB_URI && !process.env.INTERN_TEST_MONGODB_URI) {
  console.warn("[internship:test] skipped integration: set INTERNSHIP_TEST_MONGODB_URI to an isolated MongoDB test database.");
  process.exit(0);
}

const internshipIntegration = readdirSync("tests/integration")
  .filter(filename => filename.endsWith(".test.ts") && `tests/integration/${filename}` !== presenceIntegration)
  .map(filename => `tests/integration/${filename}`);
process.exit(run(internshipIntegration));
