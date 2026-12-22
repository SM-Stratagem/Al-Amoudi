"use client";
/**
 * §2 — useSx: the only way a page reads data.
 *
 * loading     true only while there is NO data at all
 * refreshing  true while data is on screen and a new answer is coming
 *
 * De-dupes identical in-flight requests, aborts when the last consumer
 * unmounts, keeps the previous data while a new URL loads, and keeps the
 * last good data when a refresh fails.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { newActionKey, sxGet, sxSend, sxUrl, SxError, type Params } from "./api";
import { toast } from "./toast";

/* ------------------------------------------------------------- the cache */

interface Entry {
  data: unknown;
  error: SxError | null;
  /** epoch ms of the last successful answer */
  at: number;
  inflight: Promise<unknown> | null;
  controller: AbortController | null;
  consumers: number;
  version: number;
  /** The failure already announced by a toast, so it is said once. */
  announced: SxError | null;
}

const cache = new Map<string, Entry>();
/** A cached answer older than this is shown at once and re-asked for when a
 *  page that reads it mounts again. */
const STALE_MS = 30_000;
const listeners = new Map<string, Set<() => void>>();

function entry(key: string): Entry {
  let e = cache.get(key);
  if (!e) {
    e = { data: undefined, error: null, at: 0, inflight: null, controller: null, consumers: 0, version: 0, announced: null };
    cache.set(key, e);
  }
  return e;
}

function emit(key: string) {
  const e = entry(key);
  e.version++;
  listeners.get(key)?.forEach((fn) => fn());
}

function subscribe(key: string, fn: () => void) {
  let set = listeners.get(key);
  if (!set) { set = new Set(); listeners.set(key, set); }
  set.add(fn);
  return () => {
    set!.delete(fn);
    if (set!.size === 0) listeners.delete(key);
  };
}

function fetchKey(key: string, path: string, params?: Params): Promise<unknown> {
  const e = entry(key);
  if (e.inflight) return e.inflight;
  const controller = new AbortController();
  e.controller = controller;
  /* Only the request that is still current may write the entry. An aborted
     or superseded one settling late used to null out the NEW request's
     inflight/controller: loading flipped off mid-fetch, dedupe broke, and
     the new request could no longer be aborted (every StrictMode mount,
     and any quick A→B→A filter flip). */
  const current = () => entry(key).controller === controller;
  const p = sxGet<unknown>(path, params, { signal: controller.signal })
    .then((data) => {
      if (!current()) return data;
      const cur = entry(key);
      cur.data = data;
      cur.error = null;
      cur.at = Date.now();
      cur.inflight = null;
      cur.controller = null;
      emit(key);
      return data;
    })
    .catch((err) => {
      if (!current()) { if (err instanceof DOMException && err.name === "AbortError") return undefined; throw err; }
      const cur = entry(key);
      cur.inflight = null;
      cur.controller = null;
      if (err instanceof DOMException && err.name === "AbortError") { emit(key); return undefined; }
      /* keep the last good data on screen; the error rides alongside it */
      cur.error = err instanceof SxError ? err : new SxError("server", 500, "Something went wrong. Try again.");
      emit(key);
      throw err;
    });
  e.inflight = p;
  emit(key);
  return p;
}

/** Re-fetch every mounted hook whose path starts with this prefix. */
export function mutateSx(prefix: string): void {
  const want = `/api/data/${prefix.replace(/^\/+/, "")}`;
  for (const [key, e] of cache) {
    if (!key.startsWith(want)) continue;
    if (e.consumers === 0) { cache.delete(key); continue; }
    /* A read already in flight began before the write: re-using it would
       show the pre-write answer. Drop it and ask again. */
    e.controller?.abort();
    e.controller = null;
    e.inflight = null;
    const [path, query] = splitKey(key);
    void fetchKey(key, path, queryToParams(query)).catch(() => {});
  }
}

export function clearSxCache(): void {
  for (const e of cache.values()) e.controller?.abort();
  cache.clear();
  for (const set of listeners.values()) set.forEach((fn) => fn());
}

function splitKey(key: string): [string, string] {
  const bare = key.replace(/^\/api\/data\//, "");
  const i = bare.indexOf("?");
  return i === -1 ? [bare, ""] : [bare.slice(0, i), bare.slice(i + 1)];
}

function queryToParams(query: string): Params | undefined {
  if (!query) return undefined;
  const out: Params = {};
  for (const [k, v] of new URLSearchParams(query)) out[k] = v;
  return out;
}

/* --------------------------------------------------------------- the hook */

export interface UseSx<T> {
  data: T | undefined;
  error: SxError | null;
  loading: boolean;
  refreshing: boolean;
  asOf: number | null;
  refresh: () => Promise<void>;
}

export function useSx<T>(
  path: string | null,
  params?: Params,
  opts?: { poll?: number; enabled?: boolean },
): UseSx<T> {
  const enabled = (opts?.enabled ?? true) && !!path;
  const key = useMemo(
    () => (path ? sxUrl(path, params) : ""),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [path, JSON.stringify(params ?? {})],
  );

  /* keep the last rendered data while a NEW url loads, so nothing blanks out */
  const lastGood = useRef<{ key: string; data: unknown } | null>(null);

  const snapshot = useSyncExternalStore(
    useCallback((fn) => (key ? subscribe(key, fn) : () => {}), [key]),
    useCallback(() => (key ? entry(key).version : 0), [key]),
    useCallback(() => 0, []),
  );
  void snapshot;

  /* The cache is the browser's. On the server it would be one Map shared by
     every request, growing by a key for every URL ever rendered. */
  const e = key && typeof window !== "undefined" ? entry(key) : null;

  /* register as a consumer and fetch on mount / key change */
  useEffect(() => {
    if (!enabled || !key) return;
    const cur = entry(key);
    cur.consumers++;
    if (!cur.inflight && (cur.data === undefined || Date.now() - cur.at > STALE_MS)) {
      const [p, q] = splitKey(key);
      void fetchKey(key, p, queryToParams(q)).catch(() => {});
    }
    return () => {
      const c = entry(key);
      c.consumers--;
      if (c.consumers <= 0) {
        c.controller?.abort();
        c.controller = null;
        c.inflight = null;
      }
    };
  }, [key, enabled]);

  /* polling: only while the tab is visible, and immediately on return */
  useEffect(() => {
    if (!enabled || !key || !opts?.poll) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const tick = () => {
      if (document.visibilityState !== "visible") return;
      const [p, q] = splitKey(key);
      void fetchKey(key, p, queryToParams(q)).catch(() => {});
    };
    const onVisible = () => { if (document.visibilityState === "visible") tick(); };
    timer = setInterval(tick, opts.poll);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      if (timer) clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [key, enabled, opts?.poll]);

  /* A failure must never pass for "nothing here". Many reads never look at
     `error` (a filter's options, a side panel), so when one fails with
     nothing on screen and the component did not read `error` to show it
     itself, say so once in a toast. Refusals (signed out, no access) are
     left to the page: they are answers, not breakdowns. */
  const errorRead = useRef(false);
  errorRead.current = false;
  const failed = e?.error ?? null;
  useEffect(() => {
    if (!failed || !e || errorRead.current || e.data !== undefined || e.announced === failed) return;
    if (!["offline", "unavailable", "server", "timeout", "busy"].includes(failed.code)) return;
    e.announced = failed;
    toast.error(failed.message);
  });

  const refresh = useCallback(async () => {
    if (!key) return;
    const [p, q] = splitKey(key);
    try { await fetchKey(key, p, queryToParams(q)); } catch { /* the error is already on the entry */ }
  }, [key]);

  if (e && e.data !== undefined) lastGood.current = { key, data: e.data };

  /* The previous URL's data bridges the wait for a new one, never a failure:
     shown under a failed key it would be another filter's rows labelled as
     this one's. */
  const data = (e && e.data !== undefined ? e.data
    : e?.error ? undefined : lastGood.current?.data) as T | undefined;
  const hasData = data !== undefined;

  return {
    data,
    get error() { errorRead.current = true; return failed; },
    /* True from the first render, before the effect has started the fetch:
       otherwise every page painted its empty state ("nothing here") first. */
    loading: enabled ? !hasData && !e?.error : false,
    refreshing: hasData && !!e?.inflight,
    asOf: e?.at || null,
    refresh,
  };
}

/* --------------------------------------------------------------- writes */

export interface UseAction {
  /** Send a write. The same key goes with every attempt until one succeeds,
   *  so pressing "Save" again after a dropped connection, or twice by
   *  accident, is one change on the server and not two. */
  run: <T>(
    method: "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    body?: unknown,
    opts?: { params?: Params; signal?: AbortSignal },
  ) => Promise<T>;
  /** True while a send is in flight: hold the button busy on it. */
  busy: boolean;
  /** Start a new action (a different form, a new record): a fresh key. */
  reset: () => void;
}

/** One idempotency key per user action, for a form or a dialog.
 *
 *  const save = useAction();
 *  await save.run("POST", "tasks", form);   // retries reuse the key
 *
 *  The key is dropped once a send succeeds, so the next submit is a new
 *  action. A failed send keeps it: the retry is the same action. */
export function useAction(): UseAction {
  const key = useRef<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = useCallback(async <T,>(
    method: "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    body?: unknown,
    opts?: { params?: Params; signal?: AbortSignal },
  ): Promise<T> => {
    if (!key.current) key.current = newActionKey();
    setBusy(true);
    try {
      const out = await sxSend<T>(method, path, body, { ...opts, idem: key.current });
      key.current = null;
      return out;
    } finally {
      setBusy(false);
    }
  }, []);
  const reset = useCallback(() => { key.current = null; }, []);
  return { run, busy, reset };
}

/** A one-shot read outside React (exports, AI tool calls, confirm dialogs). */
export async function readSx<T>(path: string, params?: Params): Promise<T> {
  return sxGet<T>(path, params);
}

/** Only for the demo's forced-state switch; never used by a page by itself. */
export function seedSxCache(path: string, params: Params | undefined, data: unknown): void {
  const key = sxUrl(path, params);
  const e = entry(key);
  e.data = data;
  e.at = Date.now();
  emit(key);
}
