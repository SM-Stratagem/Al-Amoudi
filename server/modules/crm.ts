/** §6 Accounts and Customers — the relationship, the scorecard, the detail. */
import type { Ctx, ModuleDef } from "../types.ts";
import { isOverCreditLimit, overCreditLimitCount } from "../measures.ts";

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  type Scope = Awaited<ReturnType<typeof u.customerScope>>;
  interface Buying {
    invoicedSales: number | null; linesBought: number | null; trendPct: number | null; trendReason: string | null;
    lostSales: number; coresOutstanding: number; deductionPct: number | null;
    byMonth: Array<{ month: string; value: number | null }>;
  }

  /** What each customer buys: the last three months against the three before,
   *  twelve months of sales, lost sales, cores owed. For `codes`, or everyone in scope. */
  /* ponytail: one IN list of every code; past ~30,000 customers split it into chunks. */
  async function buyingOf(cs: Scope, customers: Array<Record<string, unknown>>): Promise<{ months: string[]; by: Map<string, Buying> }> {
    const months = u.monthsBack(12);
    const recent = months.slice(-3);
    const codes = customers.map((c) => String(c.code));
    const by = new Map<string, Buying>();
    if (codes.length === 0) return { months, by };
    const inCodes = `IN (${codes.map(() => "?").join(",")})`;
    const sales = await store.query<{ customer_code: string; month: string; value: number; lines: number }>(
      `SELECT m.customer_code, m.month, SUM(COALESCE(m.value,0)) AS value, COUNT(*) AS lines
         FROM movements m
        WHERE m.kind IN ('sale','issue') AND m.customer_code ${inCodes} AND m.month >= ?${cs.clause("m.customer_code")}
        GROUP BY m.customer_code, m.month`, [...codes, months[0], ...cs.params]);
    const lost = new Map((await store.query<{ customer_code: string; n: number }>(
      `SELECT customer_code, COUNT(*) AS n FROM lost_sales WHERE customer_code ${inCodes} AND month >= ? GROUP BY customer_code`,
      [...codes, recent[0]])).map((l) => [l.customer_code, Number(l.n)]));
    const cores = new Map((await store.query<{ customer_code: string; due: number }>(
      `SELECT customer_code, SUM(due_qty - returned_qty) AS due FROM cores WHERE due_qty > returned_qty AND customer_code ${inCodes} GROUP BY customer_code`,
      codes)).map((c) => [c.customer_code, Number(c.due)]));
    for (const c of customers) {
      const code = String(c.code);
      const own = sales.filter((x) => x.customer_code === code);
      const sum = (ms: string[], f: (x: typeof own[number]) => number) => own.filter((x) => ms.includes(x.month)).reduce((a, x) => a + f(x), 0);
      const recentValue = sum(recent, (x) => Number(x.value));
      const earlierValue = sum(months.slice(-6, -3), (x) => Number(x.value));
      by.set(code, {
        invoicedSales: own.length === 0 ? null : recentValue,
        linesBought: own.length === 0 ? null : sum(recent, (x) => Number(x.lines)),
        trendPct: earlierValue > 0 ? ((recentValue - earlierValue) / earlierValue) * 100 : null,
        trendReason: earlierValue > 0 ? null : "Not enough history to compare.",
        lostSales: lost.get(code) ?? 0,
        coresOutstanding: cores.get(code) ?? 0,
        deductionPct: (Number(c.rebate_pct ?? 0) + Number(c.settlement_pct ?? 0)) || null,
        byMonth: months.map((m) => {
          const f = own.find((x) => x.month === m);
          return { month: m, value: f ? Number(f.value) : null };
        }),
      });
    }
    return { months, by };
  }

  return {
    action: "crm",
    routes: {
      "GET accounts/list": async (req, _res, q) => {
        u.need(req, "sales.view");
        const cs = await u.customerScope(req);
        const { limit, offset } = u.page(q);
        const where: string[] = [];
        const params: Array<string | number> = [];
        for (const [key, col] of [["type", "c.type"], ["tier", "c.tier"], ["region", "c.region"], ["status", "c.status"]] as const) {
          const v = u.str(q[key]);
          if (v) { where.push(`${col} = ?`); params.push(v); }
        }
        if (q.mine === "1") { where.push("c.owner_user = ?"); params.push(req.user.id); }
        const search = u.str(q.q);
        if (search) { where.push("(LOWER(c.name) LIKE ? OR LOWER(c.code) LIKE ?)"); params.push(`%${search.toLowerCase()}%`, `%${search.toLowerCase()}%`); }
        const clause = where.length ? ` AND ${where.join(" AND ")}` : "";

        /* The Buying view ranks every customer in view by what they bought,
           so it reads them all and pages after; the Relationship view pages in SQL. */
        const buyingView = q.buying === "1";
        const page = buyingView ? "" : " LIMIT ? OFFSET ?";
        const all = await store.query<Record<string, unknown>>(
          `SELECT c.code, c.name, c.type, c.tier, c.region, c.status, c.terms,
                  c.credit_limit, c.credit_used, c.overdue_value, c.consignment, c.rebate_pct, c.settlement_pct,
                  c.last_order_on, c.last_contact_on, c.next_followup_on,
                  usr.name AS owner_name,
                  (SELECT COUNT(*) FROM tasks t WHERE t.link_kind = 'customer' AND t.link_ref = c.code
                     AND t.status NOT IN ('done','cancelled')) AS open_tasks,
                  (SELECT COUNT(*) FROM customer_sites s WHERE s.customer_code = c.code) AS sites
             FROM customers c LEFT JOIN users usr ON usr.id = c.owner_user
            WHERE 1 = 1${clause}${cs.clause("c.code")}
            ORDER BY c.name, c.code${page}`, [...params, ...cs.params, ...(buyingView ? [] : [limit, offset])],
        );
        const total = await store.one<{ n: number }>(
          `SELECT COUNT(*) AS n FROM customers c WHERE 1 = 1${clause}${cs.clause("c.code")}`, [...params, ...cs.params]);
        /* Over every account in view, not the page of fifty loaded: the
           figure on top of the list is the same count Today shows. */
        const over = await overCreditLimitCount(store, cs);
        const anyCustomer = await store.one<{ n: number }>(
          `SELECT COUNT(*) AS n FROM customers c WHERE 1 = 1${cs.clause("c.code")}`, cs.params);
        const regions = (await store.query<{ region: string }>(
          `SELECT DISTINCT c.region FROM customers c WHERE c.region IS NOT NULL AND c.region <> ''${cs.clause("c.code")} ORDER BY c.region`,
          cs.params)).map((r) => r.region);
        /* The Buying columns of the one customer list, for this page of rows. */
        const buying = buyingView ? (await buyingOf(cs, all)).by : null;
        const rows = buying
          ? [...all].sort((a, b) => (buying.get(String(b.code))?.invoicedSales ?? -1) - (buying.get(String(a.code))?.invoicedSales ?? -1))
              .slice(offset, offset + limit)
          : all;

        return {
          rows: rows.map((r) => {
            const limitV = r.credit_limit === null ? null : Number(r.credit_limit);
            const used = r.credit_used === null ? null : Number(r.credit_used);
            return {
              code: r.code, name: r.name, type: r.type, tier: r.tier, region: r.region,
              status: r.status, terms: r.terms,
              ownerName: r.owner_name,
              creditLimit: limitV, creditUsed: used,
              creditLeft: limitV === null || used === null ? null : limitV - used,
              overCredit: isOverCreditLimit({ status: String(r.status), creditLimit: limitV, creditUsed: used }) === true,
              overdueValue: r.overdue_value === null ? null : Number(r.overdue_value),
              creditReason: limitV === null ? "No credit limit on record. The ERP is not connected for this customer." : null,
              consignment: Number(r.consignment) === 1,
              lastOrderOn: r.last_order_on, lastContactOn: r.last_contact_on,
              nextFollowupOn: r.next_followup_on,
              openTasks: Number(r.open_tasks ?? 0),
              sites: Number(r.sites ?? 0),
              link: u.link("customer", String(r.code), String(r.name)),
              ...(buying?.get(String(r.code)) ?? {}),
            };
          }),
          total: Number(total?.n ?? 0),
          overCreditLimit: over.value,
          overCreditLimitReason: over.reason,
          hasData: Number(anyCustomer?.n ?? 0) > 0,
          regions,
          asOf: ctx.todayIso(), source: "crm",
        };
      },

      /** The scorecard — one row per customer with what they buy and do not. */
      "GET customers/scorecard": async (req, _res, q) => {
        u.need(req, "sales.view");
        const cs = await u.customerScope(req);
        const { limit, offset } = u.page(q);
        const customers = await store.query<Record<string, unknown>>(
          `SELECT code, name, type, tier, region, status, rebate_pct, settlement_pct
             FROM customers WHERE status <> 'closed'${cs.clause("code")} ORDER BY name`, cs.params,
        );
        const { months, by } = await buyingOf(cs, customers);
        const out = customers.map((c) => ({
          code: c.code, name: c.name, type: c.type, tier: c.tier, region: c.region, status: c.status,
          ...by.get(String(c.code))!,
          link: u.link("customer", String(c.code), String(c.name)),
        })).sort((a, b) => (b.invoicedSales ?? -1) - (a.invoicedSales ?? -1));

        return { rows: out.slice(offset, offset + limit), total: out.length, months, asOf: await u.asOf(req, "movements", "lost_sales"), source: "erp" };
      },

      "GET customers/one": async (req, _res, q) => {
        u.need(req, "sales.view");
        const code = u.str(q.code);
        if (!code) bad("Choose a customer first.");
        if (!(await u.customerVisible(req, code))) bad("You do not have access to that customer.", 403);
        const c = await store.customerByCode(code);
        if (!c) bad("We could not find that customer.", 404);

        const months = u.monthsBack(24);
        /* Their trade with the reader's own shops only: a customer two
           companies share showed each one the other's sales. */
        const ls = await u.locationScope(req);
        const sales = await store.query<{ month: string; units: number; value: number; lines: number }>(
          `SELECT month, SUM(-qty) AS units, SUM(COALESCE(value,0)) AS value, COUNT(*) AS lines
             FROM movements WHERE customer_code = ? AND kind IN ('sale','issue') AND month >= ?${ls.clause("location_code")}
            GROUP BY month ORDER BY month`, [code, months[0], ...ls.params],
        );
        const byMonth = new Map(sales.map((s) => [s.month, s]));

        const bestLines = await store.query<Record<string, unknown>>(
          `SELECT m.part_no, p.name, p.part_group, SUM(-m.qty) AS units, SUM(COALESCE(m.value,0)) AS value
             FROM movements m JOIN parts p ON p.part_no = m.part_no
            WHERE m.customer_code = ? AND m.kind IN ('sale','issue') AND m.month >= ?${ls.clause("m.location_code")}
            GROUP BY m.part_no, p.name, p.part_group ORDER BY 5 DESC LIMIT 15`, [code, months[months.length - 6], ...ls.params],
        );

        /* what peers buy that they do not */
        const peers = await store.query<{ part_no: string; buyers: number; units: number }>(
          `SELECT m.part_no, COUNT(DISTINCT m.customer_code) AS buyers, SUM(-m.qty) AS units
             FROM movements m JOIN customers c2 ON c2.code = m.customer_code
            WHERE m.kind IN ('sale','issue') AND m.month >= ? AND c2.type = ? AND c2.region = ?
              AND m.customer_code <> ?${ls.clause("m.location_code")}
            GROUP BY m.part_no HAVING COUNT(DISTINCT m.customer_code) >= 3
            ORDER BY 2 DESC LIMIT 60`,
          [months[months.length - 6], String(c.type), String(c.region), code, ...ls.params],
        );
        const theirs = new Set(bestLines.map((b) => String(b.part_no)));
        const allTheirs = await store.query<{ part_no: string }>(
          `SELECT DISTINCT part_no FROM movements WHERE customer_code = ? AND kind IN ('sale','issue')${ls.clause("location_code")}`, [code, ...ls.params]);
        for (const t of allTheirs) theirs.add(t.part_no);
        const gapPartNos = peers.filter((p) => !theirs.has(p.part_no)).slice(0, 20);
        const gapNames = gapPartNos.length
          ? await store.query<{ part_no: string; name: string; part_group: string }>(
              `SELECT part_no, name, part_group FROM parts WHERE part_no IN (${gapPartNos.map(() => "?").join(",")})`,
              gapPartNos.map((g) => g.part_no))
          : [];
        const gapBy = new Map(gapNames.map((g) => [g.part_no, g]));

        const sites = await store.query<Record<string, unknown>>(
          "SELECT code, name, region, city FROM customer_sites WHERE customer_code = ?", [code]);
        const contacts = await store.query<Record<string, unknown>>(
          "SELECT name, role, email, phone, is_primary FROM contacts WHERE customer_code = ? ORDER BY is_primary DESC", [code]);
        const activities = await store.query<Record<string, unknown>>(
          "SELECT id, at, kind, note, by_name, source FROM activities WHERE customer_code = ? ORDER BY at DESC LIMIT 40", [code]);
        const coresOut = await store.query<Record<string, unknown>>(
          `SELECT co.part_no, p.name, SUM(co.due_qty - co.returned_qty) AS due,
                  MIN(co.sold_on) AS oldest, SUM((co.due_qty - co.returned_qty) * COALESCE(co.core_charge,0)) AS value
             FROM cores co JOIN parts p ON p.part_no = co.part_no
            WHERE co.customer_code = ? AND co.due_qty > co.returned_qty
            GROUP BY co.part_no, p.name ORDER BY 3 DESC`, [code],
        );
        const corrections = await store.query<Record<string, unknown>>(
          `SELECT id, field, period, old_value, new_value, reason, at, by_name, undone_at
             FROM corrections WHERE subject = 'customer' AND subject_ref = ? ORDER BY at DESC LIMIT 20`, [code]);

        const limitV = c.credit_limit === null ? null : Number(c.credit_limit);
        const used = c.credit_used === null ? null : Number(c.credit_used);

        return {
          customer: {
            code: c.code, name: c.name, type: c.type, tier: c.tier, region: c.region,
            status: c.status, terms: c.terms, consignment: Number(c.consignment) === 1,
            creditLimit: limitV, creditUsed: used,
            creditLeft: limitV === null || used === null ? null : limitV - used,
            overdueValue: c.overdue_value === null ? null : Number(c.overdue_value),
            creditReason: limitV === null ? "No credit limit on record. The ERP is not connected for this customer." : null,
            rebatePct: c.rebate_pct === null ? null : Number(c.rebate_pct),
            settlementPct: c.settlement_pct === null ? null : Number(c.settlement_pct),
            commissionPct: c.commission_pct === null ? null : Number(c.commission_pct),
            lastOrderOn: c.last_order_on, nextFollowupOn: c.next_followup_on,
          },
          months,
          sales: months.map((m) => {
            const s = byMonth.get(m);
            return { month: m, units: s ? Number(s.units) : null, value: s ? Number(s.value) : null, lines: s ? Number(s.lines) : null };
          }),
          bestLines: bestLines.map((b) => ({
            partNo: b.part_no, name: b.name, group: b.part_group,
            units: Number(b.units), value: Number(b.value),
            link: u.link("part", String(b.part_no), String(b.part_no)),
          })),
          peerGaps: gapPartNos.map((g) => ({
            partNo: g.part_no,
            name: gapBy.get(g.part_no)?.name ?? g.part_no,
            group: gapBy.get(g.part_no)?.part_group ?? null,
            peerBuyers: Number(g.buyers), peerUnits: Number(g.units),
            link: u.link("part", g.part_no, g.part_no),
          })),
          sites, contacts,
          activities: activities.map((a) => ({ id: a.id, at: a.at, kind: a.kind, note: a.note, byName: a.by_name, source: a.source })),
          cores: coresOut.map((c2) => ({
            partNo: c2.part_no, name: c2.name, due: Number(c2.due), oldest: c2.oldest,
            daysOutstanding: u.daysBetween(String(c2.oldest), ctx.todayIso()),
            value: Number(c2.value ?? 0),
          })),
          corrections,
          asOf: await u.asOf(req, "movements", "lost_sales"), source: "erp",
        };
      },

      "POST crm/activity": async (req) => {
        u.need(req, "crm.edit");
        const b = (req.body ?? {}) as { customerCode?: string; kind?: string; note?: string; nextFollowupOn?: string };
        const code = u.str(b.customerCode);
        if (!code) bad("Choose a customer first.");
        if (!(await u.customerVisible(req, code))) bad("You do not have access to that customer.", 403);
        await store.run(
          "INSERT INTO activities (customer_code, at, kind, note, by_user, by_name, source) VALUES (?, ?, ?, ?, ?, ?, 'manual')",
          [code, Date.now(), u.str(b.kind) ?? "note", u.str(b.note), req.user.id, req.user.name],
        );
        await store.run("UPDATE customers SET last_contact_on = ?, next_followup_on = COALESCE(?, next_followup_on) WHERE code = ?",
          [ctx.todayIso(), u.str(b.nextFollowupOn), code]);
        return { ok: true, message: "Logged." };
      },

      /** Correct a figure: reason required, review step, undoable. */
      "POST crm/correct": async (req) => {
        u.need(req, "data.manage");
        const b = (req.body ?? {}) as { customerCode?: string; field?: string; period?: string; newValue?: number; reason?: string };
        const code = u.str(b.customerCode);
        const field = u.str(b.field);
        const reason = u.str(b.reason);
        if (!code || !field) bad("Choose a customer and a figure first.");
        if (!reason) bad("Say why the figure is being corrected. It is kept with the change.");
        const old = await store.one<{ v: number }>(
          "SELECT SUM(COALESCE(value,0)) AS v FROM movements WHERE customer_code = ? AND month = ? AND kind IN ('sale','issue')",
          [code, u.str(b.period) ?? ctx.todayIso().slice(0, 7)],
        );
        const r = await store.run(
          `INSERT INTO corrections (subject, subject_ref, field, period, old_value, new_value, reason, at, by_user, by_name)
           VALUES ('customer', ?, ?, ?, ?, ?, ?, ?, ?, ?) ${store.dialect === "postgres" ? "RETURNING id" : ""}`,
          [code, field, u.str(b.period), Number(old?.v ?? 0), Number(b.newValue), reason, Date.now(), req.user.id, req.user.name],
        );
        return { id: r.lastId, ok: true, message: "Correction recorded. You can undo it from the customer's history." };
      },

      "PUT crm/correct": async (req) => {
        u.need(req, "data.manage");
        const b = (req.body ?? {}) as { id?: number };
        const id = u.int(b.id);
        if (!id) bad("Choose a correction first.");
        await store.run("UPDATE corrections SET undone_at = ? WHERE id = ?", [Date.now(), id]);
        return { ok: true, message: "Correction undone." };
      },

      "GET crm/followups": async (req) => {
        u.need(req, "sales.view");
        const cs = await u.customerScope(req);
        const rows = await store.query<Record<string, unknown>>(
          `SELECT code, name, next_followup_on, last_contact_on, status, region
             FROM customers WHERE owner_user = ? AND next_followup_on IS NOT NULL${cs.clause("code")}
            ORDER BY next_followup_on LIMIT 100`, [req.user.id, ...cs.params],
        );
        return {
          rows: rows.map((r) => ({
            code: r.code, name: r.name, nextFollowupOn: r.next_followup_on,
            lastContactOn: r.last_contact_on, status: r.status, region: r.region,
            overdue: String(r.next_followup_on) < ctx.todayIso(),
            link: u.link("customer", String(r.code), String(r.name)),
          })),
          total: rows.length,
        };
      },
    },

    idem: ["POST crm/activity", "POST crm/correct"],
  };
};
