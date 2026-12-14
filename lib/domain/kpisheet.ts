/**
 * What a hand-kept KPI sheet says, and what measuring it says back.
 *
 * A spreadsheet that decides who gets paid a bonus is a system, whether or
 * not anybody calls it one — and like any system it can contradict itself,
 * change the meaning of a column halfway down, and reach an answer by a rule
 * nobody has written down. None of that shows up in the figures; it shows up
 * only when the rows are compared against each other.
 *
 * Everything here measures. Nothing is told what to find: the contradiction
 * is two rows disagreeing, the basis change is a step far outside the rest of
 * the series, and the rule is whatever reproduces the column — or the proof
 * that nothing on those columns can.
 */

export interface TrackerMonth {
  employee: string;
  store: string;
  /** YYYY-MM */
  month: string;
  targetPct: number | null;
  /** Pass | Fail, as the sheet writes it */
  gate: string | null;
  marginPct: number | null;
  costOfSales: number | null;
  purchases: number | null;
  /** Eligible | Review, as the sheet writes it */
  status: string | null;
  note: string | null;
}

export interface TrackerPeriod {
  employee: string;
  periodType: string;
  start: string;
  end: string;
  observed: number | null;
  eligible: number | null;
  review: number | null;
  recentStatus: string | null;
  /** YES | NO, as the sheet writes it */
  answer: string | null;
}

export interface Defect {
  /* "unmatched" is the importer's own: a person the sheet names who is on
     nobody's employee file. It is not a measurement of the sheet, so nothing
     here raises it — but it belongs in the same list a page reads. */
  kind: "contradiction" | "basis_break" | "status_rule" | "unmatched";
  subject: string;
  /** the month it happens at, where it happens at one */
  month: string | null;
  headline: string;
  detail: string;
  /** the size of what was measured, so a page can sort by it */
  measure: number | null;
}

const money = (n: number) => Math.round(n).toLocaleString("en-GB");
const pct = (n: number) => `${n.toFixed(2)}%`;

/** Whole months from one ISO date to another, inclusive of both ends. */
export function spanMonths(start: string, end: string): number {
  const a = { y: Number(start.slice(0, 4)), m: Number(start.slice(5, 7)) };
  const b = { y: Number(end.slice(0, 4)), m: Number(end.slice(5, 7)) };
  return (b.y - a.y) * 12 + (b.m - a.m) + 1;
}

/* ------------------------------------------------- 1. it contradicts itself */

/**
 * Two period rows that agree on every input and disagree on the answer.
 *
 * The comparison is on the figures — person, dates, counts, most recent
 * status — and deliberately not on the label, because the label is the thing
 * under suspicion. Whatever the two rows call themselves, identical inputs
 * that produce opposite answers mean the answer is not a function of the
 * inputs, and nobody reading the sheet can tell which one to act on.
 */
export function contradictions(periods: TrackerPeriod[]): Defect[] {
  const groups = new Map<string, TrackerPeriod[]>();
  for (const p of periods) {
    if (p.answer === null) continue;
    const key = [p.employee, p.start, p.end, p.observed, p.eligible, p.review, p.recentStatus].join("|");
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(p);
  }

  const out: Defect[] = [];
  for (const rows of groups.values()) {
    const answers = [...new Set(rows.map((r) => r.answer))];
    if (rows.length < 2 || answers.length < 2) continue;
    const span = spanMonths(rows[0].start, rows[0].end);
    const lines = rows.map((r) =>
      `"${r.periodType}" ${r.start} to ${r.end} — ${r.observed} months observed, ${r.eligible} eligible, `
      + `${r.review} under review, most recent ${r.recentStatus} — answers ${r.answer}`);
    out.push({
      kind: "contradiction",
      subject: rows[0].employee,
      month: null,
      headline: `${rows.length} reward rows for ${rows[0].employee} carry the same figures and disagree on the answer.`,
      detail: `${lines.join(". ")}. The rows differ in nothing a figure can see, so the answer is not`
        + ` being worked out from the figures. Both windows run ${span} months, so two labels are`
        + ` describing one period, and whichever label is read first decides whether the bonus is paid.`,
      measure: rows.length,
    });
  }
  return out;
}

/* ----------------------------------------------- 2. the basis changes mid-way */

export interface SeriesKey { key: keyof TrackerMonth; label: string }

/**
 * A money column that steps, rather than moves.
 *
 * Trade varies month to month; the basis of a measurement is not supposed to.
 * So the test is a month-on-month change far outside the rest of its own
 * series — at least fourfold, and at least four times the ordinary month's
 * move — in a money column, with the sales column beside it staying inside
 * its own ordinary range. Sales that did not move while cost of sales fell
 * eightfold is not a quiet month. It is two different measurements printed in
 * one column.
 */
export function basisBreak(
  months: TrackerMonth[],
  moneyKeys: SeriesKey[],
  sanity: SeriesKey,
): Defect[] {
  const rows = [...months].sort((a, b) => a.month.localeCompare(b.month));
  if (rows.length < 4) return [];

  const steps = (k: keyof TrackerMonth) => {
    const v = rows.map((r) => r[k]);
    if (v.some((x) => typeof x !== "number" || !Number.isFinite(x) || x <= 0)) return null;
    const nums = v as number[];
    return nums.slice(1).map((x, i) => Math.log(x / nums[i]));
  };
  const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)];

  interface Break { label: string; at: number; fold: number; from: number; to: number }
  const breaks: Break[] = [];
  for (const { key, label } of moneyKeys) {
    const r = steps(key);
    if (!r) continue;
    const mid = median(r.map(Math.abs));
    let at = 0;
    for (let i = 1; i < r.length; i++) if (Math.abs(r[i]) > Math.abs(r[at])) at = i;
    /* Fourfold is the floor, so an ordinary busy month never trips it; four
       times the median is what makes it an outlier in its OWN series rather
       than against a number picked here. */
    if (Math.abs(r[at]) < Math.log(4) || Math.abs(r[at]) < 4 * mid) continue;
    breaks.push({
      label, at, fold: Math.exp(Math.abs(r[at])),
      from: rows[at][key] as number, to: rows[at + 1][key] as number,
    });
  }
  if (breaks.length === 0) return [];

  const sane = steps(sanity.key);
  const out: Defect[] = [];
  for (const at of [...new Set(breaks.map((b) => b.at))].sort((a, b) => a - b)) {
    const here = breaks.filter((b) => b.at === at);
    const moved = here.map((b) =>
      `${b.label} ${b.to < b.from ? "falls" : "rises"} ${b.fold.toFixed(1)}-fold `
      + `(${money(b.from)} to ${money(b.to)})`).join(", and ");

    let aside = `${sanity.label} could not be checked alongside it.`;
    if (sane) {
      const others = sane.filter((_, i) => i !== at).map(Math.abs);
      const quiet = Math.abs(sane[at]) <= Math.max(...others);
      aside = quiet
        ? `${sanity.label} moved ${pct(100 * (Math.exp(sane[at]) - 1))} across the same join, which is`
          + ` inside its ordinary range — so the business did not shrink, the measurement changed.`
        : `${sanity.label} moved ${pct(100 * (Math.exp(sane[at]) - 1))} across the same join as well,`
          + ` so some of this may be real trade.`;
    }

    out.push({
      kind: "basis_break",
      subject: here.map((b) => b.label).join(" and "),
      month: rows[at + 1].month,
      headline: `${here.length > 1 ? "Two money columns step" : "A money column steps"}`
        + ` between ${rows[at].month} and ${rows[at + 1].month}.`,
      detail: `${moved}. ${aside} Months up to ${rows[at].month} are therefore not on the same footing`
        + ` as ${rows[at + 1].month} onwards, and any total or average that crosses that join is adding`
        + ` two different things together.`,
      measure: Math.max(...here.map((b) => b.fold)),
    });
  }
  return out;
}

/* ------------------------------- 3. the status does not follow from the columns */

export interface RuleTerm { label: string; column: string; covers: string[] }

export interface RuleFinding {
  /** pairs where the month judged worse is better on every column */
  dominance: Array<{ worse: string; better: string }>;
  /** terms that together reproduce every Review month and no Eligible one */
  terms: RuleTerm[];
  reproduces: boolean;
  /** Review months no term explains */
  uncovered: string[];
  /** columns the reproducing rule never needed */
  idle: string[];
}

const gateRank = (g: string | null) => (g === null ? null : g.toLowerCase() === "fail" ? 0 : 1);

/**
 * Whether a rule on the columns can reproduce the status column.
 *
 * Two measurements, and the first is a proof rather than a search. If a month
 * is at least as good as another on every column and still carries the worse
 * status, then no rule that treats those columns as "higher is better" can
 * produce the column — no threshold, no weighting, none of them. One such
 * pair settles it, and no amount of fitting will get round it.
 *
 * The second asks what WOULD reproduce it. Every candidate term is built from
 * the data: the gate, each column against the one beside it, and a threshold
 * at each observed value. A term is allowed only if it is true of no Eligible
 * month, and the terms are then taken in order of how many Review months they
 * explain. If they cover all of them, the rule is real and is named. What it
 * never needed to use is named too — a column the business believes is a gate
 * but that has never once decided anything is a gate nobody has tested.
 */
export function statusRule(months: TrackerMonth[]): { finding: RuleFinding; defects: Defect[] } {
  const rows = months.filter((m) => m.status !== null).sort((a, b) => a.month.localeCompare(b.month));
  const review = rows.filter((m) => m.status === "Review");
  const eligible = rows.filter((m) => m.status === "Eligible");

  const dominance: Array<{ worse: string; better: string }> = [];
  for (const a of review) {
    for (const b of eligible) {
      const g = [gateRank(a.gate), gateRank(b.gate)];
      if (a.targetPct === null || b.targetPct === null || a.marginPct === null || b.marginPct === null) continue;
      if (g[0] === null || g[1] === null) continue;
      if (a.targetPct >= b.targetPct && g[0] >= g[1] && a.marginPct >= b.marginPct) {
        dominance.push({ worse: a.month, better: b.month });
      }
    }
  }
  /* The widest gap first: any one pair settles it, but the one that beats the
     Eligible month by the most is the one a reader argues with least. */
  const gap = (d: { worse: string; better: string }) => {
    const a = rows.find((m) => m.month === d.worse)!, b = rows.find((m) => m.month === d.better)!;
    return (a.targetPct! - b.targetPct!) + (a.marginPct! - b.marginPct!);
  };
  dominance.sort((x, y) => gap(y) - gap(x));

  /* candidate terms, all read off the data */
  const candidates: Array<{ label: string; column: string; test: (m: TrackerMonth) => boolean | null }> = [
    { label: "the discipline gate reads Fail", column: "discipline gate", test: (m) => m.gate === null ? null : gateRank(m.gate) === 0 },
    { label: "purchases are more than the cost of sales", column: "purchases against cost of sales",
      test: (m) => m.purchases === null || m.costOfSales === null ? null : m.purchases > m.costOfSales },
  ];
  for (const [key, column, unit] of [["targetPct", "sales target achieved", "%"], ["marginPct", "rolling 3-month margin", "%"]] as const) {
    for (const t of [...new Set(rows.map((m) => m[key]).filter((v): v is number => v !== null))].sort((a, b) => a - b)) {
      candidates.push({
        label: `${column} is under ${t}${unit}`, column,
        test: (m) => (m[key] === null ? null : (m[key] as number) < t),
      });
    }
  }

  const valid = candidates
    .map((c) => ({ ...c, covers: review.filter((m) => c.test(m) === true).map((m) => m.month) }))
    .filter((c) => c.covers.length > 0 && eligible.every((m) => c.test(m) !== true));

  const left = new Set(review.map((m) => m.month));
  const terms: RuleTerm[] = [];
  while (left.size > 0) {
    let best: (typeof valid)[number] | null = null;
    let bestN = 0;
    for (const c of valid) {
      const n = c.covers.filter((m) => left.has(m)).length;
      if (n > bestN) { best = c; bestN = n; }
    }
    if (!best) break;
    terms.push({ label: best.label, column: best.column, covers: best.covers.filter((m) => left.has(m)) });
    for (const m of best.covers) left.delete(m);
  }

  const used = new Set(terms.map((t) => t.column));
  const idle = ["sales target achieved", "rolling 3-month margin", "discipline gate"].filter((c) => !used.has(c));
  const finding: RuleFinding = {
    dominance, terms, reproduces: left.size === 0 && review.length > 0,
    uncovered: [...left].sort(), idle,
  };

  const defects: Defect[] = [];
  if (dominance.length > 0) {
    const d = dominance[0];
    const worse = rows.find((m) => m.month === d.worse)!;
    const better = rows.find((m) => m.month === d.better)!;
    defects.push({
      kind: "status_rule",
      subject: "monthly status",
      month: d.worse,
      headline: `The monthly status does not follow from the three columns printed beside it.`,
      detail: `${d.worse} (${pct(worse.targetPct!)} of target, gate ${worse.gate}, margin ${pct(worse.marginPct!)})`
        + ` is at least as good as ${d.better} (${pct(better.targetPct!)}, gate ${better.gate},`
        + ` margin ${pct(better.marginPct!)}) on every one of them, and is marked ${worse.status} while`
        + ` ${d.better} is marked ${better.status}. No threshold on those three columns can produce that,`
        + ` whichever way it is set${dominance.length > 1 ? `, and there ${dominance.length === 2 ? "is 1 other pair" : `are ${dominance.length - 1} other pairs`} like it` : ""}.`,
      measure: dominance.length,
    });
  }
  if (finding.reproduces) {
    defects.push({
      kind: "status_rule",
      subject: "monthly status",
      month: null,
      headline: `What does reproduce the status column: ${terms.map((t) => t.label).join(", or ")}.`,
      detail: `Those ${terms.length === 1 ? "term reproduces" : "terms together reproduce"} all`
        + ` ${review.length} Review months and none of the ${eligible.length} Eligible ones.`
        + (idle.length > 0
          ? ` Over these ${rows.length} months no bar on ${idle.join(" or ")} was needed to tell the two`
            + ` apart, so whatever bar the business sets there has never once decided a month — it is`
            + ` carried in the sheet untested.`
          : "")
        + ` That is a rule read back off ${rows.length} months, not one anybody here has signed, and`
        + ` nothing in this system applies it: the stored status is the business's decision and is`
        + ` kept exactly as it was recorded.`,
      measure: terms.length,
    });
  } else if (review.length > 0) {
    defects.push({
      kind: "status_rule",
      subject: "monthly status",
      month: null,
      headline: `No rule on these columns reproduces the status column.`,
      detail: `The closest attempt — ${terms.length > 0 ? terms.map((t) => t.label).join(", or ") : "no term at all"}`
        + ` — leaves ${finding.uncovered.length} Review month${finding.uncovered.length === 1 ? "" : "s"}`
        + ` unexplained: ${finding.uncovered.join(", ")}. ${finding.uncovered.length === 1 ? "That month looks" : "Those months look"}`
        + ` no worse on any column than months the sheet calls Eligible, so the status carries a judgement`
        + ` that is not in the sheet. It is stored as the business's decision and nothing here recomputes it.`,
      measure: finding.uncovered.length,
    });
  }
  return { finding, defects };
}
