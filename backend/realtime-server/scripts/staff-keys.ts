/**
 * Staff keys: one per staff member and tool, for the staff API (/staff/v1) that the admin MCP
 * server calls on their behalf. A key only looks things up, unless it is made with --prepare-changes:
 * then the tool can also prepare changes, and each one waits until that person approves it in the dashboard.
 *
 *   bun run staff-keys -- list [--email you@company.com]
 *   bun run staff-keys -- create --email you@company.com --label "Your Name · Claude Code" --scope test --days 7 --out ~/.olentra/staff-key --yes
 *   bun run staff-keys -- revoke --id STK-… --yes
 *
 * Without --yes, `create` and `revoke` only show what they would do. `create` writes the key to
 * --out (a new file only you can read) or, without --out, prints it once. Only its hash is stored,
 * so it can never be shown again. This needs the database connection string, so only operators
 * can run it.
 *
 * Unlike the other operator scripts this one never runs the domain's `initialize`: that is the whole
 * start-up routine (index checks, seeds, backfills), and a key needs none of it.
 */
import { closeSync, existsSync, fchmodSync, lstatSync, mkdirSync, openSync, rmSync, statSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { internshipMongoUri } from "../src/config/env";
import { connectInternDatabase, createInternshipDomain } from "../src/app/command-dispatcher";
import { emailValue } from "../src/shared/ids";
import { createStaffKeys, keyFolderWarning, STAFF_KEY_LIMITS, type PublicStaffKey, type StaffKeyScope } from "../src/modules/staff-access/staff-keys";

const [command = "", ...rest] = process.argv.slice(2);
const usage = [
  "Usage:",
  "  bun run staff-keys -- list [--email E]",
  `  bun run staff-keys -- create --email E --label L --scope real|test [--days N] [--prepare-changes] [--out FILE] --yes   (N is 1 to ${STAFF_KEY_LIMITS.maxDays}, ${STAFF_KEY_LIMITS.defaultDays} when left out)`,
  "  bun run staff-keys -- revoke --id STK-… --yes",
  "Without --yes, create and revoke only show what they would do.",
].join("\n");

// Nothing here may reach a terminal or a log by accident: not the connection string, not a key.
const hide = (text: string) => text.replace(/mongodb(\+srv)?:\/\/\S+/gi, "mongodb://[hidden]").replace(/osk_[A-Za-z0-9_-]{20,}/g, "osk_[hidden]");
const say = (message: string) => console.info(`[staff-keys] ${message}`);
function fail(message: string): never {
  console.error(`[staff-keys] ${hide(message)}`);
  process.exit(1);
}

// Stricter than the other scripts: this one writes a credential, so a mistyped flag (--day 7) or an
// unquoted label must stop the run instead of being skipped and leaving a default in its place.
const allowed: Record<string, string[]> = { list: ["email"], create: ["email", "label", "scope", "days", "prepare-changes", "out", "yes"], revoke: ["id", "yes"] };
if (!Object.hasOwn(allowed, command)) fail(usage);
const flags = new Map<string, string | true>();
for (let index = 0; index < rest.length; index++) {
  const item = rest[index]!;
  if (!item.startsWith("--")) fail(`There is text that belongs to no flag. Put a value with spaces in quotes.\n${usage}`);
  const name = item.slice(2), next = rest[index + 1];
  if (!allowed[command]!.includes(name)) fail(`"${command}" has no flag --${name}.\n${usage}`);
  if (flags.has(name)) fail(`--${name} is given twice.`);
  // These take no value, so "--yes no" is stopped as stray text instead of counting as a yes.
  if (name !== "yes" && name !== "prepare-changes" && next !== undefined && !next.startsWith("--")) { flags.set(name, next); index++; }
  else flags.set(name, true);
}
const option = (name: string) => typeof flags.get(name) === "string" ? String(flags.get(name)) : "";

const email = emailValue(option("email"));
if ((command === "create" || flags.has("email")) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail("Provide a valid --email.");
const label = option("label").trim(), scope = option("scope"), keyId = option("id").trim(), confirmed = flags.has("yes");
let days: number = STAFF_KEY_LIMITS.defaultDays, outFile = "";
if (command === "create") {
  if (!label) fail("Provide a --label that says whose key this is and which tool uses it, for example \"Your Name · Claude Code\".");
  if (scope !== "real" && scope !== "test") fail("Provide --scope real (live records) or --scope test (Test mode accounts only).");
  if (flags.has("days")) {
    days = /^\d{1,4}$/.test(option("days")) ? Number(option("days")) : 0;
    // Checked here as well as in the key store, because the expiry is shown before anything is written.
    if (days < 1 || days > STAFF_KEY_LIMITS.maxDays) fail(`Provide --days as a whole number from 1 to ${STAFF_KEY_LIMITS.maxDays}.`);
  }
  if (flags.has("out")) {
    if (!option("out")) fail("Provide a file path after --out.");
    // A quoted "~/…" reaches us unexpanded; without this it would become a folder named "~".
    outFile = path.resolve(option("out").replace(/^~(?=$|\/)/, homedir()));
  }
}
// Checked here so that a key pasted in place of its id is refused without being repeated.
if (command === "revoke" && !/^STK-[0-9a-f-]{36}$/.test(keyId)) fail("Provide --id with the key's id as `list` shows it (STK-…), not the key itself.");

const uri = internshipMongoUri();
if (!uri) fail("Set INTERNSHIP_MONGODB_URI in backend/realtime-server/.env (or the environment).");

const when = (date: Date | null) => date ? `${date.toISOString().slice(0, 16).replace("T", " ")} UTC` : "never";
const scopeNote = (value: StaffKeyScope) => value === "test" ? "test (Test mode accounts only)" : "real (live records)";
const rightsNote = (readOnly: boolean) => readOnly ? "looks things up only" : "looks things up, and prepares changes that the person approves in the dashboard";
const exists = (file: string) => { try { lstatSync(file); return true; } catch { return false; } };

/** Claims the key's file before the key exists, so a key is never created that can't be handed over. */
function reserveKeyFile(file: string) {
  const folder = path.dirname(file);
  if (!existsSync(folder)) mkdirSync(folder, { recursive: true, mode: 0o700 });
  let descriptor: number;
  // "wx" refuses anything already there (a symlink too), so an existing file is never overwritten.
  try { descriptor = openSync(file, "wx", 0o600); }
  catch (error: any) { throw new Error(error?.code === "EEXIST" ? `${file} already exists. Choose another --out path, or remove that file first.` : `The key file ${file} can't be created: ${error?.message || error}`); }
  // The umask can only narrow the mode given above; this sets it exactly.
  fchmodSync(descriptor, 0o600);
  return {
    write(secret: string) {
      const text = `${secret}\n`;
      if (writeSync(descriptor, text) !== Buffer.byteLength(text)) throw new Error("only part of it was written");
      closeSync(descriptor);
    },
    discard() { try { closeSync(descriptor); } catch { /* already closed */ } rmSync(file, { force: true }); },
    /** A folder that was already there keeps its mode, so the operator is told when it is open to others. Windows has no such modes. */
    folderWarning() { try { return process.platform === "win32" ? null : keyFolderWarning(folder, statSync(folder).mode); } catch { return null; } },
  };
}

let connection: Awaited<ReturnType<typeof connectInternDatabase>>;
try { connection = await connectInternDatabase(uri); }
catch (error: any) { fail(`The database can't be reached: ${error?.message || error}`); }
try {
  // Built but not initialised, on purpose: see the note at the top.
  const domain = createInternshipDomain(connection);
  const keys = createStaffKeys(domain);
  say(`Database "${connection.db.databaseName}", collections prefixed "${domain.prefix}".`);

  const describe = (key: PublicStaffKey) => {
    say(`Key: ${key.id} "${key.label}", ending …${key.tokenHint}`);
    say(`Staff member: ${key.accountName || "(account not found)"}, role ${key.staffRole ?? "none"}`);
    say(`Scope: ${scopeNote(key.scope)}`);
    say(`Rights: ${rightsNote(key.readOnly)}`);
    say(`Status: ${key.status}; created ${when(key.createdAt)}; expires ${when(key.expiresAt)}; last used ${when(key.lastUsedAt)}${key.revokedAt ? `; revoked ${when(key.revokedAt)}` : ""}`);
  };

  if (command === "list") {
    const listed = await keys.operator.list(flags.has("email") ? { email } : {});
    say(`${listed.length} staff key(s)${flags.has("email") ? ` for ${email}` : ""}, newest first${listed.length === STAFF_KEY_LIMITS.listMax ? ` (only the newest ${STAFF_KEY_LIMITS.listMax} are shown)` : ""}:`);
    for (const key of listed) {
      console.info(`  ${key.id}  ${key.status.padEnd(7)}  ${key.scope.padEnd(4)}  …${key.tokenHint}  ${key.accountName || "(account not found)"} (${key.staffRole ?? "no role"})  "${key.label}"${key.readOnly ? "" : "  prepares changes"}`);
      console.info(`      created ${when(key.createdAt)}  ·  expires ${when(key.expiresAt)}  ·  last used ${when(key.lastUsedAt)}${key.revokedAt ? `  ·  revoked ${when(key.revokedAt)}` : ""}`);
    }
  }

  if (command === "create") {
    // Read only to show whose key this would be. Every rule is checked by the key store itself, on the --yes run.
    const account = await domain.collection("accounts").findOne({ email }, { projection: { name: 1 } });
    if (!account) throw new Error(`No account exists for ${email}. Check the address and try again.`);
    const person = await domain.account(account._id);
    const role = person?.role === "company" && person.staffRole ? `${person.staffRoleName || person.staffRole} (${person.staffRole})` : "none: this is not an active staff account with a role";
    say(`Staff member: ${account.name || "(no name)"} <${email}>`);
    say(`Role: ${role}`);
    say(`Scope: ${scopeNote(scope as StaffKeyScope)}`);
    say(`Rights: ${rightsNote(!flags.has("prepare-changes"))}`);
    say(`Label: "${label}"`);
    say(`Expires: ${when(new Date(Date.now() + days * 86_400_000))}, ${days} day(s) from now`);
    if (outFile && exists(outFile)) throw new Error(`${outFile} already exists. Choose another --out path, or remove that file first.`);
    say(outFile ? `The key goes to ${outFile} (a new file only you can read) and is not shown here.` : "The key will be printed here once. Use --out FILE to keep it off the screen.");
    if (!confirmed) say(`Nothing was written. Add --yes to create this key. The account is checked at that point (active, with a role, password set, fewer than ${STAFF_KEY_LIMITS.activePerAccount} active keys, an admin for a test key), and a refusal writes nothing either.`);
    else {
      const file = outFile ? reserveKeyFile(outFile) : null;
      let created: Awaited<ReturnType<typeof keys.operator.issue>>;
      try { created = await keys.operator.issue({ email, label, scope: scope as StaffKeyScope, expiresInDays: days, prepareChanges: flags.has("prepare-changes") }); }
      catch (error) { file?.discard(); throw error; }
      const { key, secret } = created;
      say(`Created ${key.id} for ${key.accountName || email}: scope ${key.scope}, expires ${when(key.expiresAt)}, ending …${key.tokenHint}.`);
      if (file) {
        try { file.write(secret); }
        catch (error: any) {
          file.discard();
          throw new Error(`The key was created but its file could not be written (${error?.message || error}), so nobody has it. Revoke it: bun run staff-keys -- revoke --id ${key.id} --yes`);
        }
        say(`The key is in ${outFile}. It is stored nowhere else and can't be shown again.`);
        const warning = file.folderWarning();
        if (warning) say(warning);
      } else {
        say("The key, shown this once. Keep it somewhere safe now; it can't be shown again:");
        console.info(secret);
      }
      say(`To switch it off: bun run staff-keys -- revoke --id ${key.id} --yes`);
    }
  }

  if (command === "revoke") {
    const listed = (await keys.operator.list()).find(key => key.id === keyId);
    if (listed) describe(listed);
    else say(`${keyId} is not among the ${STAFF_KEY_LIMITS.listMax} newest keys, or doesn't exist, so its details can't be shown here.`);
    if (listed?.status === "revoked") say("This key is already revoked. Nothing to do.");
    else if (!confirmed) say("Nothing was written. Add --yes to revoke this key.");
    else {
      const revoked = await keys.operator.revoke({ id: keyId });
      // Only a key too old for the list gets here unseen, so it is shown now.
      if (!listed) describe(revoked);
      say(`${revoked.id} ("${revoked.label}") is revoked as of ${when(revoked.revokedAt)}. It stops working on its next request.`);
    }
  }
} catch (error: any) {
  console.error(`[staff-keys] ${hide(String(error?.message || error))}`);
  process.exitCode = 1;
} finally {
  await connection.client.close();
}
