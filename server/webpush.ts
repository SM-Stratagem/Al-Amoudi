/**
 * Web Push with node:crypto alone: no web-push package.
 *
 *   RFC 8291  message encryption for Web Push (aes128gcm, ECDH P-256, HKDF)
 *   RFC 8188  the aes128gcm content coding it rides on
 *   RFC 8292  VAPID: the server says who it is with an ES256 JWT
 *
 * A browser that allows notifications hands the page a subscription: an
 * https endpoint at its push service (Google, Mozilla, Apple, Microsoft), a
 * P-256 public key (p256dh) and a 16-byte auth secret. We encrypt the
 * payload to that key, sign a short-lived token with our VAPID private key,
 * and POST the result to the endpoint. The push service cannot read it; the
 * service worker on the device decrypts it and shows the notification.
 *
 * server/messaging.test.ts plays the browser: it decrypts what sendPush
 * sends with its own key pair and checks the VAPID signature.
 */
import {
  createECDH, createCipheriv, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign,
} from "node:crypto";

export interface VapidKeys {
  /** The uncompressed P-256 point (65 bytes), base64url. Browsers want this. */
  publicKey: string;
  /** The private scalar (32 bytes), base64url. Encrypted at rest. */
  privateKey: string;
}

export interface Vapid extends VapidKeys {
  /** mailto: or https: — how the push service can reach whoever runs this. */
  subject: string;
}

export interface PushSubscriptionKeys {
  endpoint: string;
  /** base64url, 65 bytes */
  p256dh: string;
  /** base64url, 16 bytes */
  auth: string;
}

export interface PushResult {
  ok: boolean;
  /** HTTP status from the push service; null when it never answered. */
  status: number | null;
  /** 404 or 410: the subscription is gone for good and should be deleted. */
  gone: boolean;
  error?: string;
}

export type FetchLike = (url: string, init: {
  method: string; headers: Record<string, string>; body?: Uint8Array | string; signal?: AbortSignal;
}) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

const b64u = (b: Uint8Array | Buffer) => Buffer.from(b).toString("base64url");
const fromB64u = (s: string) => Buffer.from(s, "base64url");

/** A fresh VAPID key pair. */
export function generateVapidKeys(): VapidKeys {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = privateKey.export({ format: "jwk" }) as { x: string; y: string; d: string };
  const pub = Buffer.concat([Buffer.from([0x04]), fromB64u(jwk.x), fromB64u(jwk.y)]);
  return { publicKey: b64u(pub), privateKey: jwk.d };
}

/** True when the pair is the shape a browser and a push service accept. */
export function vapidKeysValid(keys: { publicKey: string; privateKey: string }): boolean {
  try {
    const pub = fromB64u(keys.publicKey);
    const d = fromB64u(keys.privateKey);
    if (pub.length !== 65 || pub[0] !== 0x04 || d.length !== 32) return false;
    /* The public key must be the one the private key makes. */
    const ecdh = createECDH("prime256v1");
    ecdh.setPrivateKey(d);
    return ecdh.getPublicKey().equals(pub);
  } catch {
    return false;
  }
}

function vapidPrivateKey(keys: { publicKey: string; privateKey: string }) {
  const pub = fromB64u(keys.publicKey);
  return createPrivateKey({
    key: {
      kty: "EC", crv: "P-256",
      x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)), d: keys.privateKey,
    },
    format: "jwk",
  });
}

/** RFC 8292 §2: a JWT for one push service origin, good for twelve hours. */
export function vapidAuthorization(endpoint: string, vapid: Vapid, now = Date.now()): string {
  const aud = new URL(endpoint).origin;
  const header = b64u(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64u(Buffer.from(JSON.stringify({
    aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: vapid.subject,
  })));
  const input = `${header}.${claims}`;
  /* ES256 in a JWT is the raw r||s pair, not the DER that sign() gives by default. */
  const sig = sign("sha256", Buffer.from(input), { key: vapidPrivateKey(vapid), dsaEncoding: "ieee-p1363" });
  return `vapid t=${input}.${b64u(sig)}, k=${vapid.publicKey}`;
}

/** The record size we declare. One record holds the whole payload. */
const RECORD_SIZE = 4096;
/** The most a payload may be: one record, less the tag and the delimiter. */
export const MAX_PAYLOAD_BYTES = RECORD_SIZE - 16 - 1 - 86;

/**
 * RFC 8291 §3–4: encrypt `plaintext` for one subscriber. Returns the whole
 * request body: the aes128gcm header (salt, record size, our public key)
 * followed by the single encrypted record.
 *
 * `salt` and `serverKeys` are for tests only; normally both are fresh.
 */
export function encryptPayload(
  plaintext: Uint8Array,
  sub: { p256dh: string; auth: string },
  opts?: { salt?: Buffer; ecdh?: ReturnType<typeof createECDH> },
): Buffer {
  const uaPublic = fromB64u(sub.p256dh);
  const authSecret = fromB64u(sub.auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) throw new Error("The subscription's p256dh key is not a P-256 public key.");
  if (authSecret.length !== 16) throw new Error("The subscription's auth secret is not 16 bytes.");
  if (plaintext.byteLength > MAX_PAYLOAD_BYTES) throw new Error(`A push payload is at most ${MAX_PAYLOAD_BYTES} bytes.`);

  const ecdh = opts?.ecdh ?? createECDH("prime256v1");
  if (!opts?.ecdh) ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const salt = opts?.salt ?? randomBytes(16);

  /* §3.3–3.4: the input keying material, bound to both public keys and the
     subscriber's auth secret. */
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", shared, authSecret, keyInfo, 32));
  /* RFC 8188 §2.2–2.3: the content key and the nonce. One record, so the
     sequence number is zero and the nonce is used as it is. */
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));

  /* The last (and only) record ends with the 0x02 delimiter. No padding. */
  const record = Buffer.concat([Buffer.from(plaintext), Buffer.from([0x02])]);
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([cipher.update(record), cipher.final(), cipher.getAuthTag()]);

  const header = Buffer.alloc(16 + 4 + 1);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

export interface PushOptions {
  /** Seconds the push service keeps it for a device that is off. */
  ttl?: number;
  urgency?: "very-low" | "low" | "normal" | "high";
  /** A later push with the same topic replaces one still waiting. */
  topic?: string;
  timeoutMs?: number;
}

/**
 * Send one push. `payload` is JSON-encoded; the service worker reads
 * { title, body, url, tag } from it. 404 and 410 mean the browser has
 * dropped the subscription: the caller deletes it.
 */
export async function sendPush(
  sub: PushSubscriptionKeys,
  payload: unknown,
  vapid: Vapid,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
  opts: PushOptions = {},
): Promise<PushResult> {
  let body: Buffer;
  let authorization: string;
  try {
    body = encryptPayload(Buffer.from(JSON.stringify(payload), "utf8"), sub);
    authorization = vapidAuthorization(sub.endpoint, vapid);
  } catch (e) {
    return { ok: false, status: null, gone: false, error: e instanceof Error ? e.message : String(e) };
  }
  const headers: Record<string, string> = {
    "Content-Type": "application/octet-stream",
    "Content-Encoding": "aes128gcm",
    TTL: String(Math.max(0, Math.round(opts.ttl ?? 86_400))),
    Urgency: opts.urgency ?? "normal",
    Authorization: authorization,
  };
  if (opts.topic) headers.Topic = opts.topic.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32);
  try {
    const res = await fetchImpl(sub.endpoint, {
      method: "POST", headers, body: new Uint8Array(body),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    });
    if (res.ok) return { ok: true, status: res.status, gone: false };
    const text = await res.text().catch(() => "");
    return {
      ok: false, status: res.status, gone: res.status === 404 || res.status === 410,
      error: `${res.status}${text ? `: ${text.slice(0, 200)}` : ""}`,
    };
  } catch (e) {
    return { ok: false, status: null, gone: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/* ------------------------------------------------------ checking a sub */

/** Push services a browser may hand us. Anything else is refused: the
 *  server POSTs to this address, so an open choice would let anyone make
 *  it call an address of their choosing. */
const PUSH_HOST_SUFFIXES = [
  "googleapis.com",              // Chrome, Edge on Android, Samsung, Opera, Brave
  "push.services.mozilla.com",   // Firefox
  "push.apple.com",              // Safari, and iPhone apps added to the home screen
  "notify.windows.com",          // Edge on Windows
];

export function pushEndpointAllowed(endpoint: string): boolean {
  let url: URL;
  try { url = new URL(endpoint); } catch { return false; }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
  const host = url.hostname.toLowerCase();
  return PUSH_HOST_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
}

/** base64url of exactly `bytes` bytes (and, for a public key, a P-256 point). */
export function b64uKeyValid(value: unknown, bytes: number): boolean {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+={0,2}$/.test(value)) return false;
  const raw = fromB64u(value.replace(/=+$/, ""));
  if (raw.length !== bytes) return false;
  return bytes !== 65 || raw[0] === 0x04;
}
