import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { createHash } from "node:crypto";
import { unzipSync } from "fflate";
import { parseGithubRepo } from "../github/github-app";
import { TransientAiError } from "./groq";

/**
 * What an AI reviewer can actually read of a public-assignment hand-in: the GitHub repository
 * (downloaded as a zip from codeload, which needs no token and no API quota) and the live site's
 * HTML and script bundles. Facts are worked out here in code, so the panel can show what was
 * verified rather than what the model says.
 */

export type Fetch = typeof fetch;
export type RepoFile = { path: string; size: number; text: string };
export type RepoEvidence =
  | { ok: true; owner: string; repo: string; files: RepoFile[]; tree: string[]; totalFiles: number; sourceFiles: number; facts: RepoFacts; fingerprints: string[] }
  | { ok: false; reason: string };
export type RepoFacts = { readme: boolean; packageJson: boolean; envCommitted: boolean; tests: boolean; bunElysia: boolean; three: boolean; email: boolean; typescript: boolean; languages: string[] };
export type SiteEvidence =
  | { ok: true; url: string; finalUrl: string; status: number; ms: number; title: string; description: string; text: string; scripts: string[]; three: boolean; webgl: boolean }
  | { ok: false; url: string; reason: string };

export const MAX_ZIP_BYTES = 15 * 1024 * 1024;
const MAX_HTML_BYTES = 1024 * 1024;
const MAX_BUNDLE_BYTES = 4 * 1024 * 1024;
const SKIP_DIR = /(^|\/)(node_modules|\.git|dist|build|out|\.next|\.nuxt|\.vercel|\.turbo|coverage|vendor|\.cache|public\/(models|textures|assets)|\.idea|\.vscode)\//i;
const SKIP_FILE = /(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|\.min\.(js|css)|\.map)$/i;
const BINARY = /\.(png|jpe?g|gif|webp|avif|ico|svg|bmp|tiff?|mp4|mov|webm|mp3|wav|ogg|glb|gltf|fbx|obj|hdr|exr|ktx2?|woff2?|ttf|otf|eot|zip|gz|tar|pdf|psd|blend|bin|wasm|exe|dll|so|dylib)$/i;
const SOURCE = /\.(tsx?|jsx?|mjs|cjs|vue|svelte|astro|py|go|rs|java|kt|rb|php|cs|html|css|scss|sass|less|sql|prisma|graphql|gql)$/i;
const LANGUAGE: Record<string, string> = { ts: "TypeScript", tsx: "TypeScript (React)", js: "JavaScript", jsx: "JavaScript (React)", mjs: "JavaScript", vue: "Vue", svelte: "Svelte", astro: "Astro", py: "Python", go: "Go", rs: "Rust", java: "Java", php: "PHP", html: "HTML", css: "CSS", scss: "SCSS" };

/** How important a file is to a reviewer: README and manifests first, then servers, 3D scenes and entry points. */
function priority(path: string, text: string) {
  const name = path.split("/").pop()!.toLowerCase();
  if (/^readme(\.(md|txt|rst))?$/.test(name)) return 100 - path.split("/").length;
  if (name === "package.json") return 90 - path.split("/").length;
  if (/(^|\/)\.env(\.|$)/.test(path) && !/example|sample|template/i.test(name)) return 85;
  let score = 0;
  if (/elysia|express|fastify|hono|nodemailer|resend|sendgrid|smtp|mail/i.test(text)) score += 40;
  if (/from ["'](three|@react-three)/.test(text) || /new THREE\./.test(text)) score += 35;
  if (/(^|\/)(server|api|backend|index|main|app|routes?)\.(t|j)sx?$/i.test(path) || /(^|\/)(server|api|backend)\//i.test(path)) score += 25;
  if (/vite\.config|next\.config|tsconfig|dockerfile|vercel\.json|netlify\.toml|render\.yaml/i.test(name)) score += 15;
  if (/\.(test|spec)\.|__tests__/i.test(path)) score += 10;
  if (SOURCE.test(path)) score += 10;
  return score;
}

/** A source file's content without whitespace or comments, hashed: equal hashes mean copied code. */
export function fingerprint(text: string) {
  const normalized = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "").replace(/\s+/g, "");
  return normalized.length < 200 ? null : createHash("sha256").update(normalized).digest("hex").slice(0, 24);
}

/** The share of `mine` (source-file fingerprints) also found in `theirs`. */
export function overlap(mine: string[], theirs: string[]) {
  if (!mine.length || !theirs.length) return 0;
  const other = new Set(theirs);
  return mine.filter(hash => other.has(hash)).length / mine.length;
}

/**
 * Picks what fits the model's budget: a file tree, then whole or shortened files by priority.
 * `budget` is characters of file content; each file is capped so one huge file can't crowd out the rest.
 */
export function selectFiles(entries: { path: string; bytes: Uint8Array }[], budget: number) {
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const kept: (RepoFile & { rank: number })[] = [];
  const tree: string[] = [];
  let sourceFiles = 0;
  const fingerprints: string[] = [];
  const languages = new Map<string, number>();
  const facts: RepoFacts = { readme: false, packageJson: false, envCommitted: false, tests: false, bunElysia: false, three: false, email: false, typescript: false, languages: [] };
  for (const { path, bytes } of entries) {
    if (SKIP_DIR.test(`${path}/`) || SKIP_DIR.test(path)) continue;
    tree.push(`${path} (${bytes.length} B)`);
    if (BINARY.test(path) || SKIP_FILE.test(path) || bytes.length > 400_000) continue;
    const text = decoder.decode(bytes);
    if (text.includes("\u0000")) continue;
    const name = path.split("/").pop()!.toLowerCase();
    if (/^readme/.test(name)) facts.readme = true;
    if (name === "package.json") {
      facts.packageJson = true;
      if (/"elysia"/.test(text) && /bun/i.test(text)) facts.bunElysia = true;
      if (/"(three|@react-three\/fiber)"/.test(text)) facts.three = true;
      if (/"(nodemailer|resend|@sendgrid\/mail|emailjs|@emailjs\/browser)"/.test(text)) facts.email = true;
      if (/"typescript"/.test(text)) facts.typescript = true;
    }
    if (/(^|\/)\.env(\.[a-z]+)?$/i.test(path) && !/example|sample|template/i.test(name) && /=\s*\S+/.test(text)) facts.envCommitted = true;
    if (/\.(test|spec)\.[tj]sx?$|(^|\/)__tests__\//i.test(path)) facts.tests = true;
    if (/from ["']elysia["']/.test(text)) facts.bunElysia = true;
    if (/from ["'](three|@react-three)/.test(text)) facts.three = true;
    if (SOURCE.test(path)) {
      sourceFiles++;
      const ext = path.split(".").pop()!.toLowerCase();
      if (LANGUAGE[ext]) languages.set(LANGUAGE[ext], (languages.get(LANGUAGE[ext]) || 0) + 1);
      if (ext === "ts" || ext === "tsx") facts.typescript = true;
      const hash = fingerprint(text);
      if (hash) fingerprints.push(hash);
    }
    kept.push({ path, size: bytes.length, text, rank: priority(path, text) });
  }
  facts.languages = [...languages.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([language]) => language);
  kept.sort((a, b) => b.rank - a.rank || a.size - b.size);
  const files: RepoFile[] = [];
  let used = 0;
  for (const file of kept) {
    if (file.rank <= 0 && used > budget * 0.6) continue;
    const room = budget - used;
    if (room < 400) break;
    // Secrets are never sent to the model: a committed .env shows only its variable names.
    const text = /(^|\/)\.env/.test(file.path) ? file.text.split("\n").map(line => line.replace(/=.*/, "=<redacted>")).join("\n") : file.text;
    const cap = Math.min(room, /readme/i.test(file.path) ? 4000 : 3500);
    const body = text.length > cap ? `${text.slice(0, cap)}\n… (${text.length - cap} more characters not shown)` : text;
    files.push({ path: file.path, size: file.size, text: body });
    used += body.length;
  }
  return { files, tree: tree.slice(0, 160), totalFiles: tree.length, sourceFiles, facts, fingerprints };
}

/** Downloads a public GitHub repository's default branch and selects what the reviewer reads. */
export async function fetchRepo(url: string, budget: number, fetchImpl: Fetch = fetch): Promise<RepoEvidence> {
  const parsed = parseGithubRepo(url);
  if (!parsed) return { ok: false, reason: "The repository link isn't a github.com/owner/repo address." };
  let response: Response;
  try {
    response = await fetchImpl(`https://codeload.github.com/${parsed.owner}/${parsed.repo}/zip/HEAD`, { redirect: "follow", signal: AbortSignal.timeout(60_000), headers: { "User-Agent": "olentra-assignment-review" } });
  } catch {
    throw new TransientAiError("Could not reach GitHub to download the repository.");
  }
  if (response.status === 404) return { ok: false, reason: "The repository was not found or is private, so the code could not be read." };
  if (response.status === 429 || response.status >= 500) throw new TransientAiError(`GitHub returned HTTP ${response.status} for the repository download.`, undefined, response.status === 429);
  if (!response.ok) return { ok: false, reason: `GitHub refused the repository download (HTTP ${response.status}).` };
  const declared = Number(response.headers.get("content-length") || 0);
  if (declared > MAX_ZIP_BYTES) return { ok: false, reason: "The repository is too large to review automatically (over 15 MB)." };
  const bytes = await readCapped(response, MAX_ZIP_BYTES);
  if (!bytes) return { ok: false, reason: "The repository is too large to review automatically (over 15 MB)." };
  let unzipped: Record<string, Uint8Array>;
  try { unzipped = unzipSync(bytes); } catch { return { ok: false, reason: "The repository download could not be opened." }; }
  // Entries are "<repo>-<sha>/path"; drop that top folder and directory entries.
  const entries = Object.entries(unzipped).map(([name, data]) => ({ path: name.split("/").slice(1).join("/"), bytes: data })).filter(entry => entry.path && !entry.path.endsWith("/"));
  if (!entries.length) return { ok: false, reason: "The repository is empty." };
  return { ok: true, ...parsed, ...selectFiles(entries, budget) };
}

async function readCapped(response: Response, max: number) {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array(await response.arrayBuffer());
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
  return out;
}

/** Private, loopback, link-local and other non-public addresses: never fetched. */
export function isPrivateAddress(address: string) {
  if (isIP(address) === 4) {
    const [a, b] = address.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b! >= 64 && b! <= 127) || (a === 169 && b === 254) || (a === 172 && b! >= 16 && b! <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a! >= 224;
  }
  const lower = address.toLowerCase();
  if (lower.startsWith("::ffff:")) return isPrivateAddress(lower.slice(7));
  return lower === "::" || lower === "::1" || /^f[cd]/.test(lower) || /^fe[89ab]/.test(lower) || lower.startsWith("ff");
}

export type Resolve = (host: string) => Promise<string[]>;
const defaultResolve: Resolve = async host => (await lookup(host, { all: true })).map(entry => entry.address);

/** An https URL whose host resolves only to public addresses; otherwise the reason it can't be fetched. */
export async function checkPublicUrl(raw: string, resolve: Resolve = defaultResolve): Promise<string | null> {
  let url: URL;
  try { url = new URL(raw); } catch { return "The link is not a valid web address."; }
  if (url.protocol !== "https:") return "Only https links are checked.";
  if (url.username || url.password) return "Links with credentials are not checked.";
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (/^(localhost|.*\.local|.*\.internal)$/i.test(host)) return "The link points to a private address.";
  let addresses: string[];
  try { addresses = isIP(host) ? [host] : await resolve(host); } catch { return "The site's address could not be found (DNS)."; }
  if (!addresses.length || addresses.some(isPrivateAddress)) return "The link points to a private address.";
  return null;
}

const decodeEntities = (text: string) => text.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'");

/** Reads the visible parts of a page: title, description, text and the scripts it loads. */
export function parseHtml(html: string, base: string) {
  const title = decodeEntities(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] || "").replace(/\s+/g, " ").trim().slice(0, 200);
  const description = decodeEntities(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)/i.exec(html)?.[1] || "").trim().slice(0, 300);
  const text = decodeEntities(html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim().slice(0, 2500);
  const scripts: string[] = [];
  for (const match of html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)) {
    try { scripts.push(new URL(match[1]!, base).toString()); } catch { /* not a URL */ }
  }
  return { title, description, text, scripts: scripts.slice(0, 10) };
}

async function fetchPublic(url: string, fetchImpl: Fetch, resolve: Resolve, max: number) {
  let current = url;
  for (let hop = 0; hop < 5; hop++) {
    const problem = await checkPublicUrl(current, resolve);
    if (problem) return { problem };
    const response = await fetchImpl(current, { redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { "User-Agent": "Mozilla/5.0 (compatible; OlentraAssignmentReview/1.0)", Accept: "text/html,application/javascript,*/*" } });
    if (response.status >= 300 && response.status < 400 && response.headers.get("location")) { current = new URL(response.headers.get("location")!, current).toString(); continue; }
    const bytes = await readCapped(response, max);
    return { response, finalUrl: current, bytes };
  }
  return { problem: "The site redirected too many times." };
}

/** Opens the live site like a browser's first request would, and checks its bundles for a 3D engine. */
export async function fetchSite(url: string, fetchImpl: Fetch = fetch, resolve: Resolve = defaultResolve): Promise<SiteEvidence> {
  const started = Date.now();
  let page: Awaited<ReturnType<typeof fetchPublic>>;
  try { page = await fetchPublic(url, fetchImpl, resolve, MAX_HTML_BYTES); }
  catch (error: any) { return { ok: false, url, reason: error?.name === "TimeoutError" ? "The live site did not answer within 10 seconds." : "The live site could not be reached." }; }
  if ("problem" in page) return { ok: false, url, reason: page.problem! };
  const ms = Date.now() - started;
  if (!page.response.ok) return { ok: false, url, reason: `The live site answered HTTP ${page.response.status}.` };
  const html = page.bytes ? new TextDecoder().decode(page.bytes) : "";
  const parsed = parseHtml(html, page.finalUrl);
  let three = /three(\.module)?(\.min)?\.js|@react-three/i.test(html), webgl = /WebGLRenderer|getContext\(["']webgl/i.test(html);
  for (const script of parsed.scripts.slice(0, 3)) {
    if (three && webgl) break;
    try {
      const bundle = await fetchPublic(script, fetchImpl, resolve, MAX_BUNDLE_BYTES);
      if ("problem" in bundle || !bundle.bytes) continue;
      const code = new TextDecoder().decode(bundle.bytes);
      if (/WebGLRenderer|THREE\.|three\.module|REVISION\s*=\s*["']1\d\d/.test(code)) three = true;
      if (/WebGLRenderer|getContext\(["']webgl2?/.test(code)) webgl = true;
    } catch { /* a bundle that fails to load is not fatal */ }
  }
  return { ok: true, url, finalUrl: page.finalUrl, status: page.response.status, ms, ...parsed, three, webgl };
}
