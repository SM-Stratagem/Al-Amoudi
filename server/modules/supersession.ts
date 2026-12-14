/** §5.4 chains, pooling and loop detection as a service to the other modules. */
import type { Ctx, ModuleDef } from "../types.ts";
import { findLoops, fullChain, poolAlongChain, walkForward, type ChainPart } from "../../lib/domain/supersession.ts";

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  /**
   * The chain around ONE part, read a hop at a time.
   *
   * The part page and the stock locator used to read every row in the
   * catalogue to walk a chain of a handful of codes, on every click on a
   * part number, against Neon. This reads only the rows the chain touches:
   * one per hop, plus one for the codes superseded onto this part. Ends at
   * what to sell today.
   *
   * It goes FORWARD the whole way but only ONE hop back, which is what the
   * two pages have always drawn. So FL-01118, the live code, shows
   * FL-01070 → FL-01118 and not the three older codes that also end on it,
   * while FL-01095 at the other end shows all five. GET supersession/chain
   * is the one that walks back the whole way, through walkBackward. If the
   * pages should show the far end too, call fullChain here instead and give
   * it the predecessor map — that is a second query per hop, not a scan.
   */
  async function chainAround(partNo: string): Promise<{ parts: ChainPart[]; looped: boolean; loopAt: string | null }> {
    type Row = { part_no: string; name: string; status: string; superseded_by: string | null };
    const cols = "part_no, name, status, superseded_by";
    const asPart = (r: Row): ChainPart =>
      ({ partNo: r.part_no, name: r.name, status: r.status, supersededBy: r.superseded_by });

    const forward: ChainPart[] = [];
    const seen = new Set<string>();
    let looped = false;
    let loopAt: string | null = null;
    let cur: string | null = partNo;
    while (cur) {
      if (seen.has(cur)) { looped = true; loopAt = cur; break; }
      seen.add(cur);
      const row: Row | undefined = await store.one<Row>(`SELECT ${cols} FROM parts WHERE part_no = ?`, [cur]);
      /* A replacement number the catalogue does not hold still belongs on
         the chain: the page shows it so somebody can go and look for it. */
      forward.push(row ? asPart(row) : { partNo: cur, name: cur, status: "current", supersededBy: null });
      cur = row?.superseded_by ?? null;
    }

    const back = await store.query<Row>(
      `SELECT ${cols} FROM parts WHERE superseded_by = ? ORDER BY part_no`, [partNo]);

    return { parts: [...back.map(asPart).reverse(), ...forward], looped, loopAt };
  }

  async function maps() {
    const rows = await store.query<{ part_no: string; name: string; status: string; superseded_by: string | null }>(
      "SELECT part_no, name, status, superseded_by FROM parts");
    const by = new Map<string, ChainPart>(rows.map((r) => [r.part_no, {
      partNo: r.part_no, name: r.name, status: r.status, supersededBy: r.superseded_by,
    }]));
    const replaces = new Map<string, string[]>();
    for (const r of rows) {
      if (!r.superseded_by) continue;
      const list = replaces.get(r.superseded_by) ?? [];
      list.push(r.part_no);
      replaces.set(r.superseded_by, list);
    }
    return { by, replaces, rows };
  }

  return {
    action: "supersession",
    routes: {
      "GET supersession/chain": async (req, _res, q) => {
        u.need(req, "stock.view");
        const partNo = u.str(q.partNo);
        if (!partNo) bad("Choose a part first.");
        const { by, replaces } = await maps();
        if (!by.has(partNo)) bad("We could not find that part.", 404);
        const chain = fullChain(partNo, by, replaces);

        const cfg = await store.settings();
        const pooling = (cfg["parts.poolSupersession"] ?? "1") === "1";

        /* The chain itself is the catalogue's and the same for everyone, but
           what is on the shelf and what has sold are this reader's own. Left
           unscoped they were the group's, shown under one company's name and
           under that company's date. */
        const scope = await u.locationScope(req);

        const stock = chain.parts.length
          ? await store.query<{ part_no: string; units: number }>(
              `SELECT part_no, SUM(COALESCE(on_hand,0)) AS units FROM stock_lines
                WHERE part_no IN (${chain.parts.map(() => "?").join(",")})${scope.clause("location_code")}
                GROUP BY part_no`, [...chain.parts, ...scope.params])
          : [];
        const stockBy = new Map(stock.map((s) => [s.part_no, Number(s.units)]));

        const months = u.monthsBack(12);
        const demand = chain.parts.length
          ? await store.query<{ part_no: string; units: number }>(
              `SELECT part_no, SUM(units) AS units FROM fact_month
                WHERE part_no IN (${chain.parts.map(() => "?").join(",")}) AND month >= ?${scope.clause("location_code")}
                GROUP BY part_no`,
              [...chain.parts, months[0], ...scope.params])
          : [];
        const demandBy = new Map(demand.map((d) => [d.part_no, Number(d.units)]));

        const pooledStock = poolAlongChain(chain.parts, (p) => stockBy.get(p) ?? null, { noun: "stock", enabled: pooling && !chain.looped });
        const pooledDemand = poolAlongChain(chain.parts, (p) => demandBy.get(p) ?? null, { noun: "demand", enabled: pooling && !chain.looped });

        return {
          partNo,
          parts: chain.parts.map((code) => ({
            partNo: code, name: by.get(code)?.name ?? code,
            status: by.get(code)?.status ?? "current",
            current: code === partNo,
            head: code === chain.head,
            onHand: stockBy.get(code) ?? null,
            demand12m: demandBy.get(code) ?? null,
            link: u.link("part", code, code),
          })),
          head: chain.head,
          looped: chain.looped,
          loopAt: chain.loopAt,
          loopWarning: chain.looped
            ? `This chain points back to itself at ${chain.loopAt}. We will not pool demand or stock along it until the loop is broken, because there is no end to follow.`
            : null,
          pooling: pooling && !chain.looped,
          pooledStock: { value: pooledStock.value, label: pooledStock.label },
          pooledDemand: { value: pooledDemand.value, label: pooledDemand.label },
          asOf: await u.asOf(req, "stock_lines", "fact_month"), source: "erp",
        };
      },

      "GET supersession/loops": async (req) => {
        u.need(req, "stock.view");
        const { rows } = await maps();
        const loops = findLoops(rows.map((r) => ({
          partNo: r.part_no, status: r.status, supersededBy: r.superseded_by,
        })));
        return {
          rows: loops.map((l) => ({
            partNo: l.partNo, loopAt: l.loopAt,
            chain: walkForward(l.partNo, new Map(rows.map((r) => [r.part_no, {
              partNo: r.part_no, name: r.name, status: r.status, supersededBy: r.superseded_by,
            } as ChainPart]))).parts,
            link: u.link("part", l.partNo, l.partNo),
          })),
          total: loops.length,
          empty: loops.length === 0 ? "No supersession chain loops back on itself. Good." : null,
        };
      },
    },

    api: { maps, chainAround },
  };
};
