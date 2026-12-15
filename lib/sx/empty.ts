/**
 * Which empty state a panel shows. Kept apart from the kit's components so
 * the rule can be tested without a browser.
 *
 * Three reasons look alike on screen and mean opposite things:
 *   nodata   — nothing has been loaded yet;
 *   filtered — data exists, but a search or a filter hides all of it;
 *   clear    — data exists and the condition is genuinely met.
 */
export type EmptyReason = "nodata" | "filtered" | "clear";

export interface EmptyCopy<A = unknown> {
  title?: string;
  description?: string;
  action?: A;
  reason?: EmptyReason;
}

/**
 * The order matters:
 *  1. the source holds nothing (hasData false) — "No data yet", whatever the
 *     page's own copy says, because good news about no data is a lie;
 *  2. a search or a filter is on — "Nothing matches", try a shorter search;
 *  3. "clear" needs hasData true: without it nobody has shown that data
 *     arrived, so it falls back to the neutral "No data yet";
 *  4. the page's own message, at the reason it gave — or with no reason at
 *     all, the plain look, when the page gave a title but no reason;
 *  5. nothing given at all — "No data yet".
 */
export function resolveEmpty<A>(
  empty: EmptyCopy<A> | undefined, filtered?: boolean, hasData?: boolean,
): EmptyCopy<A> {
  if (hasData === false) return { reason: "nodata" };
  if (filtered) {
    const own = empty?.reason === "filtered";
    return { reason: "filtered", title: own ? empty.title : undefined, description: own ? empty.description : undefined };
  }
  if (empty?.reason === "clear" && hasData !== true) return { reason: "nodata" };
  if (empty?.reason || empty?.title) {
    return { reason: empty.reason, title: empty.title, description: empty.description, action: empty.action };
  }
  return { reason: "nodata", action: empty?.action };
}
