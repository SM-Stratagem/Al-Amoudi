/**
 * §2 — the ONLY place that knows the transport.
 *
 * Every page goes through here, and here goes through one gateway route.
 * Re-pointing the whole product at a separate engine service is a change to
 * BASE in this file and nothing else.
 */

export type SxErrorCode =
  | "offline" | "signin" | "forbidden" | "missing" | "unavailable"
  | "conflict" | "toobig" | "busy" | "invalid" | "server";

export class SxError extends Error {
  code: SxErrorCode;
  status: number;
  details?: unknown;
  constructor(code: SxErrorCode, status: number, message: string, details?: unknown) {
    super(message);
    this.name = "SxError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

/** Swap this for `https://engine.internal/api/sx` and option B of §16.2 is live. */
const BASE = "/api/data";

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

export type Params = Record<string, string | number | boolean | null | undefined | (string | number)[]>;

export const COMPANY_COOKIE = "pf_company";

/** Which company the top bar is showing, or "" for the whole group.
 *  A cookie rather than a store, because the server renders the brand
 *  colours and the shell before any client code runs. */
export function currentCompany(): string {
  if (typeof document === "undefined") return "";
  const hit = document.cookie.split("; ").find((c) => c.startsWith(`${COMPANY_COOKIE}=`));
  return hit ? decodeURIComponent(hit.slice(COMPANY_COOKIE.length + 1)) : "";
}

export function setCurrentCompany(code: string): void {
  if (typeof document === "undefined") return;
  const year = 60 * 60 * 24 * 365;
  document.cookie = `${COMPANY_COOKIE}=${encodeURIComponent(code)}; path=/; max-age=${year}; samesite=lax`;
}

/** §2 params rules: drop undefined/null/""; booleans become 1/0; arrays join with commas. */
export function buildQuery(params?: Params): string {
  const sp = new URLSearchParams();
  /* Every request carries the chosen company. The server treats it as a
     narrowing only — it can never widen what somebody may see — so sending
     it on every call is safe and means no page has to remember to. */
  const company = currentCompany();
  if (company) sp.set("company", company);
  if (!params) {
    const only = sp.toString();
    return only ? `?${only}` : "";
  }
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    if (Array.isArray(v)) {
      if (v.length === 0) continue;
      sp.set(k, v.join(","));
    } else if (typeof v === "boolean") {
      sp.set(k, v ? "1" : "0");
    } else {
      sp.set(k, String(v));
    }
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

export function sxUrl(path: string, params?: Params): string {
  return `${BASE}/${String(path).replace(/^\/+/, "")}${buildQuery(params)}`;
}

const CODE_BY_STATUS: Record<number, SxErrorCode> = {
  400: "invalid", 401: "signin", 403: "forbidden", 404: "missing",
  409: "conflict", 413: "toobig", 422: "invalid", 429: "busy",
  503: "unavailable",
};

const PLAIN_BY_CODE: Record<SxErrorCode, string> = {
  offline: "You are not connected. Check your connection and try again.",
  signin: "Please sign in again to carry on.",
  forbidden: "You do not have access to this.",
  missing: "We could not find that.",
  unavailable: "This is not available yet.",
  conflict: "Someone else changed this first. Reload and try again.",
  toobig: "That file is too big. The limit is 20 MB.",
  busy: "Too many requests at once. Wait a moment and try again.",
  invalid: "Something in what was sent is not right.",
  server: "Something went wrong at our end. Try again.",
};

async function toError(res: Response): Promise<SxError> {
  const code = CODE_BY_STATUS[res.status] ?? (res.status >= 500 ? "server" : "invalid");
  let message = PLAIN_BY_CODE[code];
  let details: unknown;
  try {
    const body = await res.json();
    if (body && typeof body === "object") {
      if (typeof (body as { error?: string }).error === "string") message = (body as { error: string }).error;
      else if (typeof (body as { message?: string }).message === "string") message = (body as { message: string }).message;
      details = (body as { details?: unknown }).details;
    }
  } catch { /* a non-JSON body keeps the plain default */ }
  return new SxError(code, res.status, message, details);
}

function networkError(e: unknown): SxError {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return new SxError("offline", 0, PLAIN_BY_CODE.offline);
  }
  if (e instanceof DOMException && e.name === "AbortError") throw e;
  return new SxError("offline", 0, "We could not reach the server. Check your connection and try again.");
}

export async function sxGet<T>(path: string, params?: Params, opts?: { signal?: AbortSignal }): Promise<T> {
  let res: Response;
  try {
    res = await fetch(sxUrl(path, params), {
      method: "GET",
      signal: opts?.signal,
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
  } catch (e) { throw networkError(e); }
  if (!res.ok) throw await toError(res);
  return (await res.json()) as T;
}

let idemCounter = 0;
function newIdempotencyKey(): string {
  const rnd = typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `${rnd}-${++idemCounter}`;
}

export async function sxSend<T>(
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
  opts?: { idempotencyKey?: string | true; params?: Params; signal?: AbortSignal },
): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (opts?.idempotencyKey) {
    headers["Idempotency-Key"] =
      opts.idempotencyKey === true ? newIdempotencyKey() : opts.idempotencyKey;
  }
  let res: Response;
  try {
    res = await fetch(sxUrl(path, opts?.params), {
      method,
      headers,
      credentials: "same-origin",
      signal: opts?.signal,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) { throw networkError(e); }
  if (!res.ok) throw await toError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export async function sxUpload<T>(path: string, file: File, params?: Params): Promise<T> {
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new SxError("toobig", 413, `"${file.name}" is ${(file.size / 1048576).toFixed(1)} MB. The limit is 20 MB.`);
  }
  if (file.size === 0) {
    throw new SxError("invalid", 400, `"${file.name}" is empty. Choose a file with rows in it.`);
  }
  /* Gzip on the way out where the browser can: an Excel 5 ledger is mostly
     repeated padding, and a 3 MB one goes as about 600 KB. */
  let body: Blob = file;
  let gz = false;
  if (typeof CompressionStream !== "undefined") {
    try {
      body = await new Response(file.stream().pipeThrough(new CompressionStream("gzip"))).blob();
      gz = true;
    } catch { body = file; gz = false; }
  }
  let res: Response;
  try {
    res = await fetch(sxUrl(path, params), {
      method: "POST",
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/octet-stream",
        "x-filename": encodeURIComponent(file.name),
        ...(gz ? { "x-content-gzip": "1" } : {}),
      },
      body,
    });
  } catch (e) { throw networkError(e); }
  if (!res.ok) throw await toError(res);
  return (await res.json()) as T;
}

/** Already-plain messages, so this is the one place a page reads an error from. */
export function errorMessage(e: unknown): string {
  if (e instanceof SxError) return e.message;
  if (e instanceof Error && e.message) return e.message;
  return "Something went wrong. Try again.";
}

export function isSxError(e: unknown): e is SxError {
  return e instanceof SxError;
}
