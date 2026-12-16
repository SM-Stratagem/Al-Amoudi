/**
 * Web Push with node:crypto (server/webpush.ts). No network and no
 * database: the push service is a fake fetch, and the browser is played
 * here, with its own key pair, decrypting what we send.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto";
import {
  b64uKeyValid, encryptPayload, generateVapidKeys, pushEndpointAllowed, sendPush, vapidKeysValid, type FetchLike,
} from "./webpush.ts";

/** The receiving side of RFC 8291, as a browser does it. */
function decryptPush(body: Buffer, ua: ReturnType<typeof createECDH>, auth: Buffer): string {
  const salt = body.subarray(0, 16);
  const rs = body.readUInt32BE(16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const record = body.subarray(21 + idlen);
  assert.ok(record.length <= rs, "one record, no bigger than the declared record size");
  const shared = ua.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), ua.getPublicKey(), asPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", shared, auth, keyInfo, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const d = createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(record.subarray(record.length - 16));
  const plain = Buffer.concat([d.update(record.subarray(0, record.length - 16)), d.final()]);
  /* strip padding: the last non-zero byte is the 0x02 last-record delimiter */
  let end = plain.length - 1;
  while (end >= 0 && plain[end] === 0) end--;
  assert.equal(plain[end], 0x02, "the last record ends with the 0x02 delimiter");
  return plain.subarray(0, end).toString("utf8");
}

function subscriber() {
  const ua = createECDH("prime256v1");
  ua.generateKeys();
  const auth = randomBytes(16);
  return {
    ua, auth,
    sub: {
      endpoint: "https://fcm.googleapis.com/fcm/send/abc123",
      p256dh: ua.getPublicKey().toString("base64url"),
      auth: auth.toString("base64url"),
    },
  };
}

test("RFC 8291 Appendix A: the published example encrypts to the published bytes", () => {
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(Buffer.from("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", "base64url"));
  const out = encryptPayload(Buffer.from("When I grow up, I want to be a watermelon"), {
    p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
    auth: "BTBZMqHH6r4Tts7J_aSIgg",
  }, { salt: Buffer.from("DGv6ra1nlYgDCS1FRnbzlw", "base64url"), ecdh });
  assert.equal(out.toString("base64url"),
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_"
    + "yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
});

test("a fresh VAPID pair is a 65-byte P-256 point and a 32-byte scalar", () => {
  const k = generateVapidKeys();
  assert.equal(Buffer.from(k.publicKey, "base64url").length, 65);
  assert.equal(Buffer.from(k.publicKey, "base64url")[0], 0x04);
  assert.equal(Buffer.from(k.privateKey, "base64url").length, 32);
  assert.ok(vapidKeysValid(k));
  assert.equal(vapidKeysValid({ publicKey: generateVapidKeys().publicKey, privateKey: k.privateKey }), false,
    "keys from two different pairs are refused");
});

test("sendPush: the browser can decrypt the payload, and the VAPID token is signed and aimed right", async () => {
  const vapid = { ...generateVapidKeys(), subject: "mailto:it@example.com" };
  const { ua, auth, sub } = subscriber();
  let seen: { url: string; headers: Record<string, string>; body: Buffer } | null = null;
  const fetchImpl: FetchLike = async (url, init) => {
    seen = { url, headers: init.headers, body: Buffer.from(init.body as Uint8Array) };
    return { ok: true, status: 201, text: async () => "" };
  };
  const payload = { title: "Your code", body: "Your code is 123456. It expires in 10 minutes.", url: "/dashboard", tag: "code-reset" };
  const r = await sendPush(sub, payload, vapid, fetchImpl, { ttl: 600, urgency: "high", topic: "code-reset" });
  assert.deepEqual(r, { ok: true, status: 201, gone: false });
  assert.ok(seen);
  const s = seen as { url: string; headers: Record<string, string>; body: Buffer };
  assert.equal(s.url, sub.endpoint);
  assert.equal(s.headers["Content-Encoding"], "aes128gcm");
  assert.equal(s.headers.TTL, "600");
  assert.equal(s.headers.Urgency, "high");
  assert.equal(s.headers.Topic, "code-reset");
  assert.deepEqual(JSON.parse(decryptPush(s.body, ua, auth)), payload);

  /* RFC 8292: Authorization: vapid t=<jwt>, k=<public key> */
  const m = /^vapid t=([^,]+), k=(.+)$/.exec(s.headers.Authorization);
  assert.ok(m, "the vapid authorization scheme");
  assert.equal(m![2], vapid.publicKey);
  const [h, c, sig] = m![1].split(".");
  assert.deepEqual(JSON.parse(Buffer.from(h, "base64url").toString()), { typ: "JWT", alg: "ES256" });
  const claims = JSON.parse(Buffer.from(c, "base64url").toString()) as { aud: string; exp: number; sub: string };
  assert.equal(claims.aud, "https://fcm.googleapis.com");
  assert.equal(claims.sub, "mailto:it@example.com");
  assert.ok(claims.exp > Date.now() / 1000 && claims.exp <= Date.now() / 1000 + 24 * 3600, "expires within a day");
  const pub = Buffer.from(vapid.publicKey, "base64url");
  const key = createPublicKey({
    key: { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") },
    format: "jwk",
  });
  assert.ok(verify("sha256", Buffer.from(`${h}.${c}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url")),
    "the ES256 signature verifies with the public key");
});

test("sendPush: 404 and 410 mean the subscription is gone; other failures are not", async () => {
  const vapid = { ...generateVapidKeys(), subject: "mailto:it@example.com" };
  const { sub } = subscriber();
  for (const [status, gone] of [[410, true], [404, true], [500, false], [429, false]] as const) {
    const r = await sendPush(sub, { title: "x", body: "y" }, vapid,
      async () => ({ ok: false, status, text: async () => "nope" }));
    assert.equal(r.ok, false);
    assert.equal(r.gone, gone, `status ${status}`);
  }
  const down = await sendPush(sub, { title: "x", body: "y" }, vapid, async () => { throw new Error("offline"); });
  assert.deepEqual([down.ok, down.status, down.gone], [false, null, false]);
});

test("only the known push services, over https, are accepted as endpoints", () => {
  assert.ok(pushEndpointAllowed("https://fcm.googleapis.com/fcm/send/x"));
  assert.ok(pushEndpointAllowed("https://updates.push.services.mozilla.com/wpush/v2/x"));
  assert.ok(pushEndpointAllowed("https://web.push.apple.com/QO-x"));
  assert.ok(pushEndpointAllowed("https://wns2-db5p.notify.windows.com/w/?token=x"));
  assert.equal(pushEndpointAllowed("http://fcm.googleapis.com/fcm/send/x"), false, "not https");
  assert.equal(pushEndpointAllowed("https://169.254.169.254/latest"), false, "an address of our choosing");
  assert.equal(pushEndpointAllowed("https://evilgoogleapis.com/x"), false, "a look-alike host");
  assert.equal(pushEndpointAllowed("https://fcm.googleapis.com:8443/x"), false, "an odd port");
  assert.equal(pushEndpointAllowed("not a url"), false);
});

test("subscription keys must be base64url of the right length", () => {
  const { sub } = subscriber();
  assert.ok(b64uKeyValid(sub.p256dh, 65));
  assert.ok(b64uKeyValid(sub.auth, 16));
  assert.equal(b64uKeyValid(sub.auth, 65), false);
  assert.equal(b64uKeyValid("not/base64url+", 16), false);
  assert.equal(b64uKeyValid(Buffer.alloc(65, 1).toString("base64url"), 65), false, "not an uncompressed point");
  assert.equal(b64uKeyValid(42, 16), false);
});
