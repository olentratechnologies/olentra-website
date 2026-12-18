import { NextResponse } from "next/server";
import { readSiteFeatures } from "@olentra/site-features/server/store";
import { siteRouteStatus } from "@olentra/site-features/rules";
import { featureRequestOrigin } from "@olentra/site-features/server/auth";
import { visiblePolicyPaths } from "./lib/intern/policy-routes.mjs";

const policyPaths = visiblePolicyPaths();

// Published role ids, so an unknown /careers/intern/<role> answers 404 before the page starts streaming.
const ROLE_PATH = /^\/careers\/intern\/([^/]+)\/?$/;
let knownRoles = { ids: null, at: 0 };
async function roleIds(fresh = false) {
  if (knownRoles.ids && Date.now() - knownRoles.at < (fresh ? 5_000 : 60_000)) return knownRoles.ids;
  const base = (process.env.INTERNSHIP_BACKEND_URL || process.env.NEXT_PUBLIC_INTERNSHIP_BACKEND_URL || "http://127.0.0.1:3003").replace(/\/$/, "");
  try {
    const response = await fetch(`${base}/intern/public/catalog`, { signal: AbortSignal.timeout(3000), cache: "no-store" });
    const body = response.ok ? await response.json() : null;
    if (Array.isArray(body?.data?.roles)) knownRoles = { ids: new Set(body.data.roles.map((role) => role.id)), at: Date.now() };
  } catch { /* unknown: let the page decide */ }
  return knownRoles.ids;
}
async function unknownRole(request) {
  const match = ROLE_PATH.exec(request.nextUrl.pathname);
  if (!match || request.nextUrl.searchParams.has("preview")) return false;
  const slug = decodeURIComponent(match[1]);
  // Not a role: an applicant's assignment page (its own route, reserved as a role address).
  if (slug === "assignment") return false;
  let ids = await roleIds();
  // A role published in the last minute: check again before saying it doesn't exist.
  if (ids && !ids.has(slug)) ids = await roleIds(true);
  return Boolean(ids && !ids.has(slug));
}

export async function proxy(request) {
  let state;
  try { state = await readSiteFeatures(); } catch { return new NextResponse("Website settings are temporarily unavailable.", { status: 503, headers: { "Cache-Control": "no-store" } }); }
  let status = siteRouteStatus(request.nextUrl.pathname, state.environments.Production);
  const path = request.nextUrl.pathname.replace(/\/+$/, "");
  if (status === 200 && (path === "/policies" || path.startsWith("/policies/")) && !policyPaths.has(path)) status = 404;
  if (status === 200 && await unknownRole(request)) status = 404;
  if (status === 200 && path === "/intern") {
    const destination = new URL("/careers/intern", featureRequestOrigin(request));
    destination.search = request.nextUrl.search;
    const response = NextResponse.redirect(destination, 308);
    response.headers.set("Cache-Control", "no-store, max-age=0");
    return response;
  }
  if (status === 200) { const response = NextResponse.next(); response.headers.set("Cache-Control", "no-store, max-age=0"); return response; }
  const title = status === 503 ? "We’ll be back soon" : "Page not found";
  return new NextResponse(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title} | Olentra Technologies</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#070b12;color:#fff;font-family:Arial,sans-serif;text-align:center}main{max-width:480px;padding:32px}h1{font-size:40px}p{color:#aab8ce;line-height:1.6}a{display:inline-block;background:#2563eb;color:#fff;border-radius:24px;padding:13px 24px;text-decoration:none}</style></head><body><main><p>OLENTRA TECHNOLOGIES</p><h1>${title}</h1><p>${status === 503 ? "Our website is temporarily undergoing maintenance." : "This page is currently unavailable."}</p>${status === 404 ? '<a href="/">Back to home</a>' : ""}</main></body></html>`, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store, max-age=0", "X-Robots-Tag": "noindex", ...(status === 503 ? { "Retry-After": "300" } : {}) } });
}
export const config = { matcher: ["/((?!api|_next|favicon.ico|icon.png|apple-icon.png|images|fonts|videos|models|health).*)"] };
