/**
 * Input checks for write routes, with no dependency.
 *
 * A body arrives as whatever the browser (or an agent) sent: a number may be
 * a string, an object, NaN or 1e300; a list may be a string whose characters
 * iterate. Each helper here either returns a value of the right type inside
 * the right range, or throws a 400 that names the field in plain words. A
 * bad input is never a 500, and never stored.
 *
 * `label` is how the field is named to a person ("Quantity", not "qty").
 */
import { HttpError } from "./types.ts";

const fail = (message: string): never => { throw new HttpError(message, 400); };

/* Postgres BIGINT holds far more, but nothing in this product counts past
   two billion, and a number that big is a typo or an attack. */
const INT_LIMIT = 2_147_483_647;

export interface NumOpts { min?: number; max?: number; int?: boolean }

/** A number, or null when absent. Strings of digits are accepted, because a
 *  form field sends one; anything else that is not a finite number is not. */
export function optNum(value: unknown, label: string, opts: NumOpts = {}): number | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "number" && typeof value !== "string") fail(`${label} must be a number.`);
  const n = typeof value === "number" ? value : Number(String(value).trim().replace(/,/g, ""));
  if (!Number.isFinite(n)) fail(`${label} must be a number.`);
  if (opts.int && !Number.isInteger(n)) fail(`${label} must be a whole number.`);
  const min = opts.min ?? -INT_LIMIT;
  const max = opts.max ?? INT_LIMIT;
  if (n < min) fail(min === 0 ? `${label} cannot be negative.` : `${label} must be at least ${min}.`);
  if (n > max) fail(`${label} must be ${max.toLocaleString("en-GB")} or less.`);
  return n;
}

export function num(value: unknown, label: string, opts: NumOpts = {}): number {
  const n = optNum(value, label, opts);
  if (n === null) fail(`Enter ${label.toLowerCase()}.`);
  return n as number;
}

export interface StrOpts { max?: number; pattern?: RegExp; patternHint?: string }

/** Trimmed text, or null when absent or blank. Capped, because a field
 *  with no limit is a way to fill the database. */
export function optStr(value: unknown, label: string, opts: StrOpts = {}): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" && typeof value !== "number") fail(`${label} must be text.`);
  const s = String(value).trim();
  if (s === "") return null;
  const max = opts.max ?? 500;
  if (s.length > max) fail(`${label} is too long. Keep it under ${max.toLocaleString("en-GB")} characters.`);
  if (opts.pattern && !opts.pattern.test(s)) fail(opts.patternHint ?? `${label} is not in the right form.`);
  return s;
}

export function str(value: unknown, label: string, opts: StrOpts = {}): string {
  const s = optStr(value, label, opts);
  if (s === null) fail(`Enter ${label.toLowerCase()}.`);
  return s as string;
}

/** One of a fixed set of values. */
export function oneOf<T extends string>(value: unknown, label: string, options: readonly T[], fallback?: T): T {
  if ((value === undefined || value === null || value === "") && fallback !== undefined) return fallback;
  if (typeof value !== "string" || !(options as readonly string[]).includes(value)) {
    fail(`${label} must be one of: ${options.join(", ")}.`);
  }
  return value as T;
}

/** A list, with a size limit. A string or an object here used to iterate
 *  its characters or throw a TypeError, which reached the person as a 500. */
export function list<T = unknown>(value: unknown, label: string, opts: { min?: number; max?: number } = {}): T[] {
  if (value === undefined || value === null) value = [];
  if (!Array.isArray(value)) fail(`${label} must be a list.`);
  const arr = value as T[];
  const min = opts.min ?? 0;
  const max = opts.max ?? 1_000;
  if (arr.length < min) fail(min === 1 ? `Add at least one ${label.toLowerCase().replace(/s$/, "")}.` : `${label} needs at least ${min} entries.`);
  if (arr.length > max) fail(`${label} has too many entries. The limit is ${max.toLocaleString("en-GB")} at a time.`);
  return arr;
}

/** A plain object (a JSON object, not a list, not a string). */
export function obj(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(`${label} is missing or not in the right form.`);
  return value as Record<string, unknown>;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar date as YYYY-MM-DD, or null. 2026-02-31 is refused. */
export function optDate(value: unknown, label: string): string | null {
  const s = optStr(value, label, { max: 10 });
  if (s === null) return null;
  if (!ISO_DATE.test(s)) fail(`${label} must be a date like 2026-03-31.`);
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) fail(`${label} is not a real date.`);
  return s;
}

/** A month as YYYY-MM. */
export function month(value: unknown, label: string): string {
  const s = str(value, label, { max: 7 });
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(s)) fail(`${label} must be a month like 2026-03.`);
  return s;
}

/** A yes/no that also accepts the 1/0 and "true"/"false" a form sends. */
export function bool(value: unknown, fallback = false): boolean {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "boolean") return value;
  if (value === 1 || value === "1" || value === "true" || value === "on") return true;
  if (value === 0 || value === "0" || value === "false" || value === "off") return false;
  return fallback;
}

/** True when a database error is a unique-key clash, on either engine. */
export function isUniqueViolation(e: unknown): boolean {
  const m = String((e as { message?: string })?.message ?? "");
  const code = String((e as { code?: string })?.code ?? "");
  return code === "23505" || /UNIQUE constraint failed|duplicate key value/i.test(m);
}
