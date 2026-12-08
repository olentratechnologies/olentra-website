import { DomainError } from "../../shared/errors";
import { DEFAULT_DELIVERABLES } from "./assignment-config.mjs";

/**
 * The starting brief for a new public assignment (the original Software Engineer assignment, which
 * the seeded assignment uses), the hand-in check and the deadline maths for "more time".
 */
type Deliverable = { id: string; label: string; type: string; required: boolean; hint?: string };

export const DEFAULT_ASSIGNMENT_TITLE = "Day-1 Assignment: Build a Professional 3D Website";
export const DEFAULT_ASSIGNMENT_BRIEF = `Welcome aboard! This is your first task at Olentra. You have **24 hours** from when you receive it.

## What to build
Build **any professional, responsive 3D website you like**. It can be your own portfolio, a supermarket, a product launch: the idea is yours. Whatever you choose, it should feel **enterprise-level**: a 3D experience at its heart, clear sections, an about or details area and a working contact section. Make it polished, fast and accessible, something a real company would be proud to launch.

## Need an idea? Pick one of these, or bring your own
1. **Developer or designer portfolio:** an interactive 3D workspace scene that opens into your project showcase, skills, experience and a "hire me" contact form.
2. **Smart supermarket / online grocery store:** a 3D storefront or aisle where visitors browse categories, rotate products in 3D, see today's offers and contact the store.
3. **Real-estate developer:** a 3D tour of an apartment project with a floor-plan explorer, amenities, location highlights and a site-visit enquiry form.
4. **Electric vehicle brand launch:** a 360° 3D car configurator (colours, wheels, interior), key specifications and a test-drive booking form.
5. **SaaS or fintech product:** a 3D animated product hero (for example a payment card or a dashboard), features, pricing plans and a "request a demo" form.

## Tech stack (required)
- **Frontend:** Next.js, with 3D using Three.js, React Three Fiber or similar
- **Backend:** Bun with Elysia
- **Contact section:** the form must send a real email through your Elysia backend over **SMTP using an app password** (for example a Gmail app password)

## Keep it secure
- Keep the app password and every other secret in **environment variables**
- **Never commit secrets** to your repository

## Deploy it
Deploy anywhere you like. **Vercel** is a good choice for the Next.js frontend; host the backend on any platform. The live site must work, **including the contact form**.

## What to hand in (all three)
1. **Video link** (5–10 minutes) explaining your website, its architecture, how the contact email works and the decisions you made. Use YouTube (unlisted), Loom or Google Drive (anyone with the link can view).
2. **Live website link**
3. **Public GitHub repository link**, with a README covering setup, environment variables and deployment

## AI tools
You may use **any AI tools** you like. Be ready to explain everything you submit.

## Why this matters
This is a short test. Based on it, you'll be qualified to join upcoming projects and the selection process. If your skills and output match what we expect, the next steps will come from the Olentra team. Within **two days** we'll assign projects and divide everyone into teams working on individual projects. AI tools will be provided to you soon.

## How we evaluate
3D & frontend quality · Backend (Bun + Elysia) · Working SMTP contact email · Deployment · Code quality & GitHub · Communication in your video

Good luck. We're excited to see what you build!`;

const text = (value: unknown) => typeof value === "string" ? value.trim() : "";

/** An https link, or why it isn't one. */
function httpsUrl(value: unknown, label: string) {
  const raw = text(value);
  if (!raw) throw new DomainError("INVALID_REQUEST", `Add your ${label}.`);
  let url: URL;
  try { url = new URL(raw); } catch { throw new DomainError("INVALID_REQUEST", `Your ${label} isn't a valid link. Copy it from the browser's address bar.`); }
  if (url.protocol !== "https:") throw new DomainError("INVALID_REQUEST", `Your ${label} must start with https://.`);
  if (url.username || url.password) throw new DomainError("INVALID_REQUEST", `Remove the username or password from your ${label}.`);
  if (raw.length > 500) throw new DomainError("INVALID_REQUEST", `Your ${label} is too long.`);
  return url;
}

/** How the original hand-in items are named in messages. */
const MESSAGE_LABELS: Record<string, string> = { videoUrl: "video link", liveUrl: "live website link", repoUrl: "GitHub repository link" };

/**
 * Validates a hand-in against what the assignment asked for (by default the original three links:
 * video, live site, public GitHub repository). Exported for tests.
 */
export function validateDeliverables(input: Record<string, unknown>, deliverables: readonly Deliverable[] = DEFAULT_DELIVERABLES) {
  const values: Record<string, string> & { videoUrl?: string; liveUrl?: string; repoUrl?: string } = {};
  for (const item of deliverables) {
    const label = MESSAGE_LABELS[item.id] || item.label.toLowerCase();
    const raw = text(input[item.id]);
    if (!raw) {
      if (item.required) throw new DomainError("INVALID_REQUEST", `Add your ${label}.`);
      values[item.id] = "";
      continue;
    }
    if (item.type === "text") {
      if (raw.length > 3000) throw new DomainError("INVALID_REQUEST", `Keep your ${label} to 3,000 characters.`);
      values[item.id] = raw;
      continue;
    }
    const url = httpsUrl(raw, label);
    if (item.type === "github" && (url.hostname.replace(/^www\./, "") !== "github.com" || !/^\/[\w.-]+\/[\w.-]+\/?$/.test(url.pathname.replace(/\.git$/, "")))) {
      throw new DomainError("INVALID_REQUEST", "Your GitHub link must point to a repository, like https://github.com/your-name/your-repo.");
    }
    if (item.type === "website" && ["github.com", "www.github.com"].includes(url.hostname)) throw new DomainError("INVALID_REQUEST", `Your ${label} should be the deployed site (for example on Vercel), not the GitHub repository.`);
    values[item.id] = item.type === "github" ? url.toString().replace(/\/$/, "") : url.toString();
  }
  const notes = text(input.notes);
  if (notes.length > 3000) throw new DomainError("INVALID_REQUEST", "Keep your notes to 3,000 characters.");
  return { ...values, notes };
}

/** More time counts from the later of the current deadline and now, so a missed deadline still gets real time. */
export function extendedDueAt(dueAt: string, hours: number, now = Date.now()) {
  const current = Date.parse(dueAt);
  return new Date(Math.max(Number.isFinite(current) ? current : now, now) + hours * 3600_000).toISOString();
}
