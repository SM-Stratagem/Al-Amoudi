/**
 * §2 — the ONLY place that knows the transport.
 *
 * Every page goes through here, and here goes through one gateway route.
 * Re-pointing the whole product at a separate engine service is a change to
 * BASE in this file and nothing else.
 */

export type SxErrorCode =
  | "offline" | "signin" | "forbidden" | "missing" | "unavailable"
  | "conflict" | "toobig" | "busy" | "invalid" | "server" | "timeout";

export class SxError extends Error {
  code: SxErrorCode;
  status: number;
  details?: unknown;
  /** The server's reference for a 500, for the person to quote. */
  requestId?: string;
  /** "db_unavailable", "maintenance", "signin": what the server said it was. */
  reason?: string;
  constructor(code: SxErrorCode, status: number, message: string, details?: unknown) {
    super(message);
    this.name = "SxError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

/* How long a request may take before we stop waiting and say so. Under the
   server's own 60 s limit, so the person hears from us, not from a spinner. */
const TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 120_000;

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
  503: "unavailable", 504: "timeout",
};

const PLAIN_BY_CODE: Record<SxErrorCode, string> = {
  offline: "You are not connected. Check your connection and try again.",
  signin: "Please sign in again to carry on.",
  forbidden: "You do not have access to this.",
  missing: "We could not find that.",
  unavailable: "The server is not answering just now. Try again in a minute.",
  conflict: "Someone else changed this first. Reload and try again.",
  toobig: "That file is too big. The limit is 20 MB.",
  busy: "Too many requests at once. Wait a moment and try again.",
  invalid: "Something in what was sent is not right.",
  server: "Something went wrong at our end. Try again.",
  timeout: "The server took too long to answer. Try again in a minute.",
};

/* ------------------------------------------------- leaving the page once */

let leaving = false;

/** Go somewhere else once. Every panel on a page fails at the same moment
 *  when a session ends; without this each would start its own redirect. */
function leaveFor(url: string): void {
  if (leaving || typeof window === "undefined") return;
  leaving = true;
  window.location.assign(url);
}

function here(): string {
  if (typeof window === "undefined") return "/dashboard";
  return `${window.location.pathname}${window.location.search}`;
}

async function toError(res: Response, path: string): Promise<SxError> {
  const code = CODE_BY_STATUS[res.status] ?? (res.status >= 500 ? "server" : "invalid");
  let message = PLAIN_BY_CODE[code];
  let details: unknown;
  let reason: string | undefined;
  let requestId: string | undefined;
  try {
    const body = await res.json();
    if (body && typeof body === "object") {
      if (typeof (body as { error?: string }).error === "string") message = (body as { error: string }).error;
      else if (typeof (body as { message?: string }).message === "string") message = (body as { message: string }).message;
      details = (body as { details?: unknown }).details;
      const c = (body as { code?: unknown }).code;
      if (typeof c === "string") reason = c;
      const r = (body as { requestId?: unknown }).requestId;
      if (typeof r === "string") requestId = r;
    }
  } catch { /* a non-JSON body (the host's own 502 or 504 page) keeps the plain default */ }
  const err = new SxError(code, res.status, message, details);
  err.reason = reason;
  err.requestId = requestId ?? res.headers.get("x-request-id") ?? undefined;

  /* The session ran out while the page was open. Say it once, by going to
     sign-in with the way back, rather than a dozen panels each saying
     "please sign in" with nothing to press. Only when the SERVER says it is
     a session matter: a wrong current password is also a 401. */
  if (res.status === 401 && reason === "signin" && !path.startsWith("auth/")) {
    const at = here();
    /* Pages that work signed out never bounce to sign-in. */
    if (!/^\/(login|setup|set-password|forgot-password|maintenance|offline)(\/|\?|$)/.test(at)) {
      leaveFor(`/login?next=${encodeURIComponent(at)}`);
    }
  }
  /* Signed in with a temporary password: their own comes before anything else. */
  if (res.status === 403 && reason === "change-password" && typeof window !== "undefined"
      && !window.location.pathname.startsWith("/change-password")) {
    leaveFor(`/change-password?next=${encodeURIComponent(here())}`);
  }
  /* The site went into maintenance while this page was open. */
  if (res.status === 503 && reason === "maintenance" && typeof window !== "undefined"
      && !window.location.pathname.startsWith("/maintenance") && !window.location.pathname.startsWith("/admin")) {
    leaveFor("/maintenance");
  }
  return err;
}

function networkError(e: unknown, timedOut: boolean): SxError {
  if (timedOut) return new SxError("timeout", 0, PLAIN_BY_CODE.timeout);
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return new SxError("offline", 0, PLAIN_BY_CODE.offline);
  }
  if (e instanceof DOMException && e.name === "AbortError") throw e;
  return new SxError("offline", 0, "We could not reach the server. Check your connection and try again.");
}

/** fetch with our timeout, still cancellable by the caller's own signal. */
async function timedFetch(url: string, init: RequestInit, callerSignal: AbortSignal | undefined, ms: number): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, ms);
  const onAbort = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener("abort", onAbort, { once: true });
  }
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (e) {
    /* The caller cancelled (the panel unmounted): pass that through as the
       AbortError it is, not as a failure to show. */
    if (callerSignal?.aborted && !timedOut) throw e;
    throw networkError(e, timedOut);
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener("abort", onAbort);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* A read is safe to ask twice. One more try, after a short pause, covers a
   dropped connection or a server instance that was restarting; more than
   one would keep a person waiting on something that is really down. */
const RETRY_STATUS = new Set([502, 503, 504]);

export async function sxGet<T>(path: string, params?: Params, opts?: { signal?: AbortSignal }): Promise<T> {
  const url = sxUrl(path, params);
  const init: RequestInit = { method: "GET", credentials: "same-origin", headers: { Accept: "application/json" } };
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await timedFetch(url, init, opts?.signal, TIMEOUT_MS);
    } catch (e) {
      if (attempt === 0 && e instanceof SxError && e.code !== "timeout" && !opts?.signal?.aborted) {
        await sleep(600 + Math.random() * 600);
        continue;
      }
      throw e;
    }
    if (res.ok) return (await res.json()) as T;
    if (attempt === 0 && RETRY_STATUS.has(res.status) && !opts?.signal?.aborted) {
      const err = await toError(res.clone(), path);
      /* Maintenance is not going to clear in a second; do not wait for it. */
      if (err.reason !== "maintenance") {
        const after = Number(res.headers.get("retry-after"));
        await sleep(Number.isFinite(after) && after > 0 && after <= 2 ? after * 1000 : 800 + Math.random() * 700);
        continue;
      }
    }
    throw await toError(res, path);
  }
}

/* ---------------------------------------------------- one key per action */

let idemCounter = 0;
/** A fresh idempotency key. One per user ACTION: keep it while that action
 *  is retried, and take a new one for the next action. */
export function newActionKey(): string {
  const rnd = typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `${rnd}-${++idemCounter}`;
}

/* `idempotencyKey: true` used to mint a new key on every call, so a double
   tap or a retry carried a different key and the server deduplicated
   nothing. Now the same write (method, path and body) gets the same key
   while it is in flight or after it failed, and for a few seconds after it
   succeeded. A second tap, or "try again" after a dropped connection, is
   the same action; the server returns the first answer instead of doing
   it twice. A deliberate repeat a few seconds later gets a new key. */
const SAME_ACTION_AFTER_SUCCESS_MS = 5_000;
const SAME_ACTION_AFTER_FAILURE_MS = 10 * 60_000;
const actions = new Map<string, { key: string; state: "flight" | "ok" | "failed"; at: number }>();

function actionKeyFor(fingerprint: string): string {
  const now = Date.now();
  for (const [k, v] of actions) {
    const keep = v.state === "ok" ? SAME_ACTION_AFTER_SUCCESS_MS : SAME_ACTION_AFTER_FAILURE_MS;
    if (now - v.at > keep) actions.delete(k);
  }
  const hit = actions.get(fingerprint);
  if (hit) return hit.key;
  const key = newActionKey();
  actions.set(fingerprint, { key, state: "flight", at: now });
  return key;
}

function settleAction(fingerprint: string, ok: boolean): void {
  const hit = actions.get(fingerprint);
  if (hit) { hit.state = ok ? "ok" : "failed"; hit.at = Date.now(); }
}

/* ------------------------------------------------------- the offline copy */

/** Throw away anything this browser kept for offline use. Called on
 *  sign-out: on a shared shop PC, the next person must not be shown the
 *  last person's figures. */
export async function clearOfflineData(): Promise<void> {
  if (typeof window === "undefined") return;
  try { navigator.serviceWorker?.controller?.postMessage({ type: "clear-data" }); } catch { /* no worker */ }
  try {
    if ("caches" in window) {
      const keys = await caches.keys();
      /* Every data cache, including the first worker's pc-data-v1, which
         kept /api answers and so could hand back a signed-out "me". */
      await Promise.all(keys.filter((k) => !k.startsWith("pc-shell")).map((k) => caches.delete(k)));
    }
  } catch { /* storage not available in this browser mode */ }
}

/** Stop this browser's notifications when someone signs out, so a shared
 *  shop PC does not keep showing the last person's codes and messages. The
 *  server forgets the device while the session still works; then the
 *  browser drops the subscription. Never holds up the sign-out. */
async function dropPushSubscription(): Promise<void> {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
  try {
    const reg = await Promise.race([
      navigator.serviceWorker.getRegistration(),
      new Promise<undefined>((r) => setTimeout(() => r(undefined), 1500)),
    ]);
    const sub = await reg?.pushManager?.getSubscription();
    if (!sub) return;
    await timedFetch(sxUrl("account/push"), {
      method: "DELETE", credentials: "same-origin",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: sub.endpoint }),
    }, undefined, 3000).catch(() => undefined);
    await sub.unsubscribe().catch(() => false);
  } catch { /* notifications not available here */ }
}

export async function sxSend<T>(
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
  /** idempotencyKey: true means "one key for this action" (see above); a
   *  string is a key the caller keeps itself, as useAction() does. `idem`
   *  is the same as passing a string. */
  opts?: { idempotencyKey?: string | true; idem?: string; params?: Params; signal?: AbortSignal; timeoutMs?: number },
): Promise<T> {
  if (path === "auth/sign-out") await dropPushSubscription();
  const headers: Record<string, string> = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const url = sxUrl(path, opts?.params);
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const explicit = opts?.idem ?? (typeof opts?.idempotencyKey === "string" ? opts.idempotencyKey : null);
  const fingerprint = !explicit && opts?.idempotencyKey === true ? `${method} ${url} ${payload ?? ""}` : null;
  const key = explicit ?? (fingerprint ? actionKeyFor(fingerprint) : null);
  if (key) headers["Idempotency-Key"] = key;

  /* A write is never retried here. Whether to try again is the person's
     call, and with the same key the server makes that safe. */
  let res: Response;
  try {
    res = await timedFetch(url, { method, headers, credentials: "same-origin", body: payload }, opts?.signal, opts?.timeoutMs ?? TIMEOUT_MS);
  } catch (e) {
    if (fingerprint) settleAction(fingerprint, false);
    if (path === "auth/sign-out") await clearOfflineData();
    throw e;
  }
  /* Signing in or out changes who every cached answer was for: none of it
     may outlive the change (a "me" saved signed out read as "no access"). */
  if (path === "auth/sign-out" || (path === "auth/sign-in" && res.ok)) await clearOfflineData();
  if (!res.ok) {
    if (fingerprint) settleAction(fingerprint, false);
    throw await toError(res, path);
  }
  if (fingerprint) settleAction(fingerprint, true);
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
  const res = await timedFetch(sxUrl(path, params), {
    method: "POST",
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/octet-stream",
      "x-filename": encodeURIComponent(file.name),
      ...(gz ? { "x-content-gzip": "1" } : {}),
    },
    body,
  }, undefined, UPLOAD_TIMEOUT_MS);
  if (!res.ok) throw await toError(res, path);
  return (await res.json()) as T;
}

/** Already-plain messages, so this is the one place a page reads an error from. */
export function errorMessage(e: unknown): string {
  if (e instanceof SxError) return e.message;
  if (e instanceof DOMException && e.name === "AbortError") return "Cancelled.";
  if (e instanceof Error && e.message) return e.message;
  return "Something went wrong. Try again.";
}

export function isSxError(e: unknown): e is SxError {
  return e instanceof SxError;
}
