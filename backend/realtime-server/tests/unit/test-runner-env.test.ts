import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnBunTest } from "../../scripts/bun-test.mjs";

// scripts/test.mjs runs every suite through spawnBunTest. This proves a key that
// exists only in a .env file never reaches a test process started that way.
const prefix = "ENV_GUARD_PROBE_";
const envFiles = [".env", ".env.local", ".env.test", ".env.test.local", ".env.development"];
let dir = "";

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "realtime-env-guard-"));
  for (const file of envFiles) {
    const name = file.slice(1).replaceAll(".", "_").toUpperCase();
    writeFileSync(join(dir, file), `${prefix}${name}=dummy-from-${file}\n${prefix}OVERRIDE=dummy-from-file\n`);
  }
  writeFileSync(join(dir, "probe.test.ts"), `
import { test } from "bun:test";
import { writeFileSync } from "node:fs";
test("probe", () => {
  const seen = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith(${JSON.stringify(prefix)})));
  writeFileSync(${JSON.stringify(join(dir, "seen.json"))}, JSON.stringify(seen));
});
`);
});

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function seenKeys(status: number | null) {
  expect(status).toBe(0);
  const seen = JSON.parse(readFileSync(join(dir, "seen.json"), "utf8")) as Record<string, string>;
  rmSync(join(dir, "seen.json"));
  return seen;
}

test("a test run started by the test script sees only shell variables, not .env files", () => {
  const result = spawnBunTest(["./probe.test.ts"], {
    cwd: dir,
    bun: process.execPath,
    stdio: "pipe",
    env: { ...process.env, [`${prefix}SHELL`]: "from-shell", [`${prefix}OVERRIDE`]: "from-shell" },
  });
  expect(seenKeys(result.status)).toEqual({ [`${prefix}SHELL`]: "from-shell", [`${prefix}OVERRIDE`]: "from-shell" });
}, 30_000);

test("a plain bun test run in the same folder does load the dummy .env keys", () => {
  const result = spawnSync(process.execPath, ["test", "./probe.test.ts"], { cwd: dir, env: process.env, stdio: "pipe" });
  const seen = seenKeys(result.status);
  expect(seen[`${prefix}ENV`]).toBe("dummy-from-.env");
  expect(seen[`${prefix}ENV_TEST`]).toBe("dummy-from-.env.test");
}, 30_000);
