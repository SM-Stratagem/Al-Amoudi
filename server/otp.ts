/**
 * One-time codes: for a forgotten password, for signing in, and for
 * confirming a phone number. Sent by server/messaging.ts (app notification,
 * WhatsApp or SMS, in the order the administrator chose).
 *
 *   - The code is random (crypto.randomInt) and only an HMAC of it is kept,
 *     bound to the person, the purpose and the target, with a key derived
 *     from PF_SECRET_KEY. A copy of the database does not give the codes.
 *   - It lasts messaging.codeMinutes, works once, and stops working after
 *     messaging.codeMaxTries wrong tries.
 *   - A new code needs messaging.resendSeconds since the last one, and a
 *     person gets at most messaging.maxPerHour codes an hour (all purposes).
 *   - Asking for a new code voids the older unused ones for that purpose.
 */
import { createHmac, randomInt, scryptSync, timingSafeEqual } from "node:crypto";
import type { Ctx } from "./types.ts";
import { sendCode, type Channel, type FetchLike } from "./messaging.ts";

export type OtpPurpose = "reset" | "signin" | "phone";
export const OTP_PURPOSES: readonly OtpPurpose[] = ["reset", "signin", "phone"];

export type IssueResult =
  | { sent: true; channel: Channel; to: string; expiresAt: number; test: boolean }
  | {
    sent: false;
    /** 429: asked too soon or too often. 503: nothing could send it. */
    status: 429 | 503;
    reason: string;
    /** Seconds until asking again can work, when that is known. */
    retryAfter: number | null;
  };

export type CheckResult =
  | { ok: true }
  | {
    ok: false;
    /** none: no code is waiting. expired: too late. tries: too many wrong
     *  tries. wrong: not the code (triesLeft says how many are left). */
    reason: "none" | "expired" | "tries" | "wrong";
    message: string;
    triesLeft: number | null;
  };

/* ------------------------------------------------------------- the key */

let hmacKey: Buffer | null = null;

function key(): Buffer {
  if (hmacKey) return hmacKey;
  /* The same secret server/crypto.ts uses, with a different salt, so the
     two keys are unrelated. Without one, a fixed key: a per-process random
     key (crypto.ts's answer) would make a code sent from one serverless
     instance fail on the next. /admin → Overview warns when it is missing. */
  const secret = process.env.PF_SECRET_KEY ?? process.env.NEXTAUTH_SECRET ?? "no-secret-key-set";
  hmacKey = scryptSync(secret, "otp.v1", 32);
  return hmacKey;
}

function hashCode(userId: number, purpose: string, target: string | null, code: string): string {
  return createHmac("sha256", key()).update(`${userId}\n${purpose}\n${target ?? ""}\n${code}`).digest("hex");
}

/* ------------------------------------------------------------ settings */

interface Rules { length: number; minutes: number; maxTries: number; resendSeconds: number; perHour: number }

async function rules(ctx: Ctx): Promise<Rules> {
  const n = async (k: string, fallback: number, min: number, max: number) => {
    const v = Number(await ctx.store.setting(`messaging.${k}`, String(fallback)));
    return Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback;
  };
  return {
    length: await n("codeLength", 6, 4, 10),
    minutes: await n("codeMinutes", 10, 1, 1440),
    maxTries: await n("codeMaxTries", 5, 1, 20),
    resendSeconds: await n("resendSeconds", 60, 0, 3600),
    perHour: await n("maxPerHour", 5, 1, 100),
  };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A random code of `length` digits. Leading zeros are kept. */
export function newCode(length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) out += String(randomInt(0, 10));
  return out;
}

/* ---------------------------------------------------------------- issue */

/**
 * Make a code, keep its hash, and send it. Refuses (429) when the last one
 * went out less than the resend wait ago, or the person has had their
 * hourly share. `target` is what the code is for, such as the phone number
 * being confirmed; the same target must be given to checkCode. `phone` is
 * where WhatsApp and SMS send it.
 */
export async function issueCode(ctx: Ctx, input: {
  userId: number; purpose: OtpPurpose; target: string | null; phone: string | null;
  fetchImpl?: FetchLike; now?: number;
  /** Only these channels. Confirming a phone number must reach that number. */
  only?: Channel[];
}): Promise<IssueResult> {
  const r = await rules(ctx);
  const now = input.now ?? Date.now();
  const { store } = ctx;

  const last = await store.one<{ created_at: number }>(
    "SELECT created_at FROM otp_codes WHERE user_id = ? AND purpose = ? ORDER BY created_at DESC LIMIT 1",
    [input.userId, input.purpose]);
  if (last && r.resendSeconds > 0) {
    const wait = Math.ceil((Number(last.created_at) + r.resendSeconds * 1000 - now) / 1000);
    if (wait > 0) {
      return {
        sent: false, status: 429, retryAfter: wait,
        reason: `A code was sent a moment ago. Wait ${plural(wait, "second")} before asking for another.`,
      };
    }
  }

  const hour = await store.query<{ created_at: number }>(
    "SELECT created_at FROM otp_codes WHERE user_id = ? AND created_at > ? ORDER BY created_at",
    [input.userId, now - 3_600_000]);
  if (hour.length >= r.perHour) {
    const wait = Math.max(1, Math.ceil((Number(hour[0].created_at) + 3_600_000 - now) / 1000));
    const minutes = Math.ceil(wait / 60);
    return {
      sent: false, status: 429, retryAfter: wait,
      reason: `You have asked for ${plural(hour.length, "code")} in the last hour. Try again in ${plural(minutes, "minute")}.`,
    };
  }

  /* Older codes for the same thing stop working: only the newest counts. */
  await store.run(
    "UPDATE otp_codes SET expires_at = ? WHERE user_id = ? AND purpose = ? AND used_at IS NULL AND expires_at > ?",
    [now, input.userId, input.purpose, now]);

  const code = newCode(r.length);
  const expiresAt = now + r.minutes * 60_000;
  const ins = await store.run(
    `INSERT INTO otp_codes (user_id, purpose, code_hash, target, created_at, expires_at, attempts)
     VALUES (?, ?, ?, ?, ?, ?, 0) ${store.dialect === "postgres" ? "RETURNING id" : ""}`,
    [input.userId, input.purpose, hashCode(input.userId, input.purpose, input.target, code), input.target, now, expiresAt]);
  const id = ins.lastId;

  const sent = await sendCode(ctx, {
    userId: input.userId, phone: input.phone, purpose: input.purpose, code, fetchImpl: input.fetchImpl,
    only: input.only,
  });
  if (!sent.sent) {
    /* Nobody has this code, so it must not be checkable. The row stays, and
       counts towards the hourly limit, so a failing provider cannot be
       hammered through this. */
    await store.run("UPDATE otp_codes SET expires_at = ? WHERE id = ?", [now, id]);
    return { sent: false, status: 503, reason: sent.reason, retryAfter: null };
  }
  await store.run("UPDATE otp_codes SET channel = ? WHERE id = ?", [sent.channel, id]);
  return { sent: true, channel: sent.channel, to: sent.to, expiresAt, test: sent.test };
}

/* ---------------------------------------------------------------- check */

/**
 * True once: the right code, in time, within the tries, for the same
 * target it was issued for. Every check counts as a try. Compared in
 * constant time.
 */
export async function checkCode(ctx: Ctx, input: {
  userId: number; purpose: OtpPurpose; code: string; target: string | null; now?: number;
}): Promise<CheckResult> {
  const r = await rules(ctx);
  const now = input.now ?? Date.now();
  const { store } = ctx;

  const row = await store.one<{ id: number; code_hash: string; expires_at: number; attempts: number }>(
    `SELECT id, code_hash, expires_at, attempts FROM otp_codes
      WHERE user_id = ? AND purpose = ? AND used_at IS NULL
      ORDER BY created_at DESC, id DESC LIMIT 1`,
    [input.userId, input.purpose]);
  if (!row) {
    return { ok: false, reason: "none", message: "There is no code waiting. Ask for a new one.", triesLeft: null };
  }
  if (Number(row.expires_at) <= now) {
    return { ok: false, reason: "expired", message: "That code has expired. Ask for a new one.", triesLeft: null };
  }
  if (Number(row.attempts) >= r.maxTries) {
    return { ok: false, reason: "tries", message: "Too many wrong tries. Ask for a new code.", triesLeft: 0 };
  }

  /* The try is counted before the answer is known, and only while tries
     are left, so two guesses sent at once cannot both slip under the limit. */
  const counted = await store.run(
    "UPDATE otp_codes SET attempts = attempts + 1 WHERE id = ? AND attempts < ? AND used_at IS NULL",
    [row.id, r.maxTries]);
  if (counted.changes === 0) {
    return { ok: false, reason: "tries", message: "Too many wrong tries. Ask for a new code.", triesLeft: 0 };
  }
  const attempts = Number(row.attempts) + 1;

  const typed = String(input.code ?? "").replace(/[\s-]/g, "");
  const given = Buffer.from(hashCode(input.userId, input.purpose, input.target, typed), "hex");
  const want = Buffer.from(String(row.code_hash), "hex");
  const match = /^\d{1,12}$/.test(typed) && given.length === want.length && timingSafeEqual(given, want);

  if (match) {
    const used = await store.run("UPDATE otp_codes SET used_at = ? WHERE id = ? AND used_at IS NULL", [now, row.id]);
    if (used.changes === 1) return { ok: true };
    return { ok: false, reason: "none", message: "That code has already been used. Ask for a new one.", triesLeft: null };
  }

  const left = r.maxTries - attempts;
  if (left <= 0) {
    return { ok: false, reason: "tries", message: "That code is not right, and that was the last try. Ask for a new code.", triesLeft: 0 };
  }
  return {
    ok: false, reason: "wrong", triesLeft: left,
    message: `That code is not right. You have ${plural(left, "try", "tries")} left.`,
  };
}
