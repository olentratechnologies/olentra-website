import { spawnSync } from "node:child_process";

// Bun loads .env, .env.test and .env.test.local into every `bun test` run. On a
// developer machine those files hold real credentials (object storage, email
// delivery, AI and GitHub keys), so tests would talk to real services. With
// --no-env-file the tests see only variables set in the shell, as in CI.
export const NO_ENV_FILE_FLAG = "--no-env-file";

/**
 * Runs `bun test` on the given paths without loading any .env file.
 * @param {string[]} paths
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv, bun?: string, stdio?: import("node:child_process").StdioOptions }} [options]
 */
export function spawnBunTest(paths, { cwd, env = process.env, bun = "bun", stdio = "inherit" } = {}) {
  return spawnSync(bun, ["test", NO_ENV_FILE_FLAG, ...paths], { cwd, env, stdio });
}
