/**
 * §5.4 — supersession chains are a first-class feature.
 * A part's availability, demand, reorder quantity and fill rate FOLLOW the
 * chain. Never silently merge: every pooled figure is labelled.
 */

export interface ChainPart {
  partNo: string;
  name?: string;
  status: string;
  supersededBy: string | null;
}

export interface Chain {
  /** Oldest first, ending at the part to sell today. */
  parts: string[];
  /** The part at the end of the chain, or null when it loops. */
  head: string | null;
  looped: boolean;
  loopAt: string | null;
}

/** Walks forward from a part, stopping safely if the data loops. */
export function walkForward(partNo: string, by: Map<string, ChainPart>): Chain {
  const seen = new Set<string>();
  const parts: string[] = [];
  let cur: string | null = partNo;
  while (cur) {
    if (seen.has(cur)) {
      return { parts, head: null, looped: true, loopAt: cur };
    }
    seen.add(cur);
    parts.push(cur);
    cur = by.get(cur)?.supersededBy ?? null;
  }
  return { parts, head: parts[parts.length - 1] ?? null, looped: false, loopAt: null };
}

/** Walks backward: everything this part replaces, directly or not. */
export function walkBackward(partNo: string, replaces: Map<string, string[]>): string[] {
  const out: string[] = [];
  const seen = new Set<string>([partNo]);
  const queue = [partNo];
  while (queue.length) {
    const cur = queue.shift() as string;
    for (const prev of replaces.get(cur) ?? []) {
      if (seen.has(prev)) continue;   // a loop stops here rather than hanging
      seen.add(prev);
      out.push(prev);
      queue.push(prev);
    }
  }
  return out;
}

/** The whole chain a part belongs to, oldest first. */
export function fullChain(partNo: string, by: Map<string, ChainPart>, replaces: Map<string, string[]>): Chain {
  const forward = walkForward(partNo, by);
  if (forward.looped) return forward;
  const back = walkBackward(partNo, replaces).reverse();
  return { ...forward, parts: [...back, ...forward.parts] };
}

/** Every chain in the data that loops — the quality check wants these. */
export function findLoops(parts: ChainPart[]): Array<{ partNo: string; loopAt: string }> {
  const by = new Map(parts.map((p) => [p.partNo, p]));
  const out: Array<{ partNo: string; loopAt: string }> = [];
  const settled = new Set<string>();
  for (const p of parts) {
    if (settled.has(p.partNo)) continue;
    const c = walkForward(p.partNo, by);
    for (const seen of c.parts) settled.add(seen);
    if (c.looped && c.loopAt) out.push({ partNo: p.partNo, loopAt: c.loopAt });
  }
  return out;
}

export interface PooledFigure {
  value: number | null;
  /** The parts whose figures were added, so the page can label it. */
  contributors: Array<{ partNo: string; value: number | null }>;
  pooled: boolean;
  label: string | null;
}

/** Pools a figure along the chain, ALWAYS returning the label to show. */
export function poolAlongChain(
  chain: string[],
  valueOf: (partNo: string) => number | null,
  opts?: { noun?: string; enabled?: boolean },
): PooledFigure {
  const noun = opts?.noun ?? "figures";
  const contributors = chain.map((partNo) => ({ partNo, value: valueOf(partNo) }));
  const own = contributors[contributors.length - 1]?.value ?? null;

  if (opts?.enabled === false || chain.length <= 1) {
    return { value: own, contributors, pooled: false, label: null };
  }
  const real = contributors.map((c) => c.value).filter((v): v is number => v !== null);
  const others = chain.length - 1;
  return {
    value: real.length === 0 ? null : real.reduce((a, b) => a + b, 0),
    contributors,
    pooled: true,
    label: `Includes superseded ${noun} from ${others} earlier ${others === 1 ? "part" : "parts"} in the chain.`,
  };
}
