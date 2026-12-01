import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Small AES-256-GCM helper for values that must be stored encrypted at rest, such as an intern's
 * personal Zoom join link. Sealed values look like "v1:<base64 iv|tag|ciphertext>".
 */
const VERSION = "v1:";

/** A 32-byte key from base64 (44 chars) or hex (64 chars); null when missing or the wrong size. */
export function readSecretKey(value: string | undefined | null): Buffer | null {
  const raw = (value || "").trim();
  if (!raw) return null;
  const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  return key.length === 32 ? key : null;
}

export function createSecretBox(key: Buffer) {
  if (key.length !== 32) throw new Error("The encryption key must be 32 bytes.");
  return {
    seal(plain: string) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
      return VERSION + Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
    },
    open(sealed: string) {
      if (typeof sealed !== "string" || !sealed.startsWith(VERSION)) throw new Error("Unknown sealed value.");
      const data = Buffer.from(sealed.slice(VERSION.length), "base64");
      if (data.length < 29) throw new Error("Sealed value is too short.");
      const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
      decipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8");
    },
  };
}
export type SecretBox = ReturnType<typeof createSecretBox>;
