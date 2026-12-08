/** §16.3 rule 8 — secrets are encrypted at rest (AES-256-GCM) and never
 *  sent to the browser. The key comes from the environment. */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";

let cached: Buffer | null = null;

function key(): Buffer {
  if (cached) return cached;
  const secret = process.env.PF_SECRET_KEY ?? process.env.NEXTAUTH_SECRET ?? "";
  if (!secret) {
    /* A per-process key: secrets written now cannot be read after a restart,
       which is the right failure for a demo with no key configured. */
    cached = randomBytes(32);
    return cached;
  }
  /* This salt is a format version, not a name. Renaming it would derive a
     different key and make every secret already stored undecryptable, so it
     keeps the old product name on purpose. Change it only with a migration
     that re-encrypts. */
  cached = scryptSync(secret, "partscontrol.v1", 32);
  return cached;
}

export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const out = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  const tag = c.getAuthTag();
  return `v1.${iv.toString("base64url")}.${tag.toString("base64url")}.${out.toString("base64url")}`;
}

export function decrypt(cipher: string): string | null {
  try {
    const [v, iv, tag, body] = cipher.split(".");
    if (v !== "v1") return null;
    const d = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"));
    d.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([d.update(Buffer.from(body, "base64url")), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}
