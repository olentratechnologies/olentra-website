// Server-side reads of the internship role catalog, for server-rendered careers pages.
// Uses the service's private address when configured (INTERNSHIP_BACKEND_URL), like the
// website-switch store does, and never throws: callers fall back to built-in content.
const backendUrl = () => (process.env.INTERNSHIP_BACKEND_URL || process.env.NEXT_PUBLIC_INTERNSHIP_BACKEND_URL || "http://127.0.0.1:3003").replace(/\/$/, "");
const TIMEOUT_MS = 4000;

async function read(path, init) {
  try {
    const response = await fetch(`${backendUrl()}${path}`, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) return null;
    const body = await response.json();
    return body?.ok ? body.data : null;
  } catch {
    return null;
  }
}

/** Published roles, media and the intake window; refreshed at most once a minute. */
export async function getRoleCatalog() {
  const data = await read("/intern/public/catalog", { next: { revalidate: 60 } });
  return Array.isArray(data?.roles) ? data : null;
}

const readPreview = (token) => typeof token === "string" && /^[A-Za-z0-9_-]{20,100}$/.test(token)
  ? read(`/intern/public/catalog/preview?token=${encodeURIComponent(token)}`, { cache: "no-store" })
  : Promise.resolve(null);

/** One draft role for a staff preview link (never cached). */
export async function getRolePreview(token) {
  const data = await readPreview(token);
  return data?.role ? data : null;
}

/** The careers page's draft text for a staff preview link (never cached). */
export async function getCareersPreview(token) {
  const data = await readPreview(token);
  return data?.page ? data : null;
}
