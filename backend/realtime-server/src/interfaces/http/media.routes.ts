import { DomainError } from "../../shared/errors";
import type { Principal } from "../../shared/principal";
import { MAX_UPLOAD_BYTES, MAX_VARIANTS, type MediaRef } from "../../modules/media/media.service";
import type { RateLimitName } from "../../modules/auth/rate-limit";
import { bearerToken } from "./middleware";

export const MEDIA_UPLOAD_PATH = "/intern/media";
export const MEDIA_READ_PATTERN = /^\/intern\/media\/(MED-[0-9a-f-]{36})\/(\d{2,5})$/;

type Options = {
  verify: (token: string) => Promise<Principal | null>;
  ingest: (actor: Principal | null, input: { files: Uint8Array[]; fields: Record<string, any> }) => Promise<MediaRef & Record<string, unknown>>;
  read: (id: string, width: number, link: { exp: string | null; sig: string | null }) => Promise<{ stream: ReadableStream<Uint8Array>; type: string; bytes: number; isPublic: boolean; etag: string }>;
  sendJson: (body: unknown, origin: string | null, status?: number, extra?: Record<string, string>) => Response;
  limiter?: { consume(name: RateLimitName, address: string | null, target?: string | null): Promise<void> };
};

/** Careers images: staff upload them here; pages read them here. */
export function createMediaRoutes({ verify, ingest, read, sendJson, limiter }: Options) {
  return {
    async upload(request: Request, origin: string | null) {
      const token = bearerToken(request);
      const account = token ? await verify(token) : null;
      if (!account) throw new DomainError("UNAUTHENTICATED", "Sign in to upload images.");
      const declared = Number(request.headers.get("content-length") || 0);
      if (!Number.isSafeInteger(declared) || declared <= 0 || declared > MAX_UPLOAD_BYTES) throw new DomainError("INVALID_REQUEST", `Upload at most ${MAX_UPLOAD_BYTES / 1024 / 1024} MB at a time.`);
      await limiter?.consume("upload", null, account.id);
      let form: Awaited<ReturnType<Request["formData"]>>;
      try { form = await request.formData(); }
      catch { throw new DomainError("INVALID_REQUEST", "Upload the image again from the dashboard."); }
      const parts = (form.getAll("variant") as unknown[]).filter((value): value is Blob => typeof value === "object" && value !== null && "arrayBuffer" in value);
      if (!parts.length || parts.length > MAX_VARIANTS) throw new DomainError("INVALID_REQUEST", "Upload the image again from the dashboard.");
      const files = await Promise.all(parts.map(async part => new Uint8Array(await part.arrayBuffer())));
      const field = (name: string) => { const value: unknown = form.get(name); return typeof value === "string" ? value : ""; };
      const fields = { alt: field("alt"), caption: field("caption"), kind: field("kind"), consent: { subjectName: field("consentSubject"), method: field("consentMethod"), notes: field("consentNotes") } };
      return sendJson({ ok: true, data: await ingest(account, { files, fields }) }, origin, 201);
    },
    async read(request: Request, id: string, width: number) {
      const url = new URL(request.url);
      const image = await read(id, width, { exp: url.searchParams.get("exp"), sig: url.searchParams.get("sig") });
      const headers: Record<string, string> = {
        "Content-Type": image.type,
        "Content-Length": String(image.bytes),
        ETag: image.etag,
        // A width of a published image never changes; a signed link is private and short-lived.
        "Cache-Control": image.isPublic ? "public, max-age=31536000, immutable" : "private, max-age=3000",
        "Content-Disposition": "inline",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Cross-Origin-Resource-Policy": "cross-origin",
        ...(image.isPublic ? {} : { "X-Robots-Tag": "noindex" }),
      };
      if (request.headers.get("if-none-match") === image.etag) {
        await image.stream.cancel().catch(() => undefined);
        const { "Content-Length": _length, ...rest } = headers;
        return new Response(null, { status: 304, headers: rest });
      }
      return new Response(image.stream, { headers });
    },
  };
}
