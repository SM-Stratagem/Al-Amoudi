/** §6 Prices — list, trade, net after deductions, the matrix, margin (gated). */
import type { Ctx, ModuleDef } from "../types.ts";
import * as V from "../validate.ts";

const PRECEDENCE = [
  { scope: "part", precedence: 40, label: "A price for one part" },
  { scope: "customer", precedence: 30, label: "A discount for one customer" },
  { scope: "group", precedence: 20, label: "A discount for a part group" },
  { scope: "tier", precedence: 10, label: "A discount for a tier" },
];

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  return {
    action: "pricing",
    routes: {
      "GET prices/list": async (req, _res, q) => {
        u.need(req, "sales.view");
        const { limit, offset } = u.page(q);
        const canCost = u.can(req, "cost.view");
        const where: string[] = [];
        const params: Array<string | number> = [];
        const groupName = u.str(q.group);
        if (groupName) { where.push("p.part_group = ?"); params.push(groupName); }
        const search = u.str(q.q);
        if (search) { where.push("(LOWER(p.part_no) LIKE ? OR LOWER(p.name) LIKE ?)"); params.push(`%${search.toLowerCase()}%`, `%${search.toLowerCase()}%`); }
        const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";

        const rows = await store.query<Record<string, unknown>>(
          `SELECT p.part_no, p.name, p.part_group, p.list_price, p.trade_price, p.cost, p.core_charge, p.unit
             FROM parts p ${clause} ORDER BY p.part_no LIMIT ? OFFSET ?`, [...params, limit, offset],
        );
        const total = await store.one<{ n: number }>(`SELECT COUNT(*) AS n FROM parts p ${clause}`, params);
        const customer = u.str(q.customer);
        const cust = customer ? await store.customerByCode(customer) : null;
        const deduction = cust
          ? (Number(cust.rebate_pct ?? 0) + Number(cust.settlement_pct ?? 0) + Number(cust.commission_pct ?? 0)) / 100
          : 0;

        return {
          rows: rows.map((r) => {
            const list = r.list_price === null ? null : Number(r.list_price);
            const trade = r.trade_price === null ? null : Number(r.trade_price);
            const cost = r.cost === null ? null : Number(r.cost);
            const net = trade === null ? null : trade * (1 - deduction);
            return {
              partNo: r.part_no, name: r.name, group: r.part_group, unit: r.unit,
              listPrice: list, tradePrice: trade,
              netAfterDeductions: net,
              customerPrice: customer ? net : null,
              gapVsListPct: list && trade ? ((list - trade) / list) * 100 : null,
              coreCharge: r.core_charge === null ? null : Number(r.core_charge),
              marginPct: canCost && net !== null && cost !== null && net > 0 ? ((net - cost) / net) * 100 : null,
              marginReason: canCost && cost === null ? "No cost on record for this part." : null,
              link: u.link("part", String(r.part_no), String(r.part_no)),
            };
          }),
          total: Number(total?.n ?? 0),
          customer: cust ? { code: cust.code, name: cust.name, deductionPct: deduction * 100 } : null,
          asOf: ctx.todayIso(), source: "erp",
        };
      },

      "GET prices/matrix": async (req) => {
        u.need(req, "sales.view");
        const rules = await store.query<Record<string, unknown>>(
          "SELECT id, scope, tier, customer_code, part_no, part_group, discount_pct, price, precedence FROM price_rules ORDER BY precedence DESC, id");
        const groups = await store.query<{ name: string }>("SELECT name FROM part_groups ORDER BY name");
        const tiers = ["A", "B", "C"];
        const grid = tiers.map((tier) => ({
          tier,
          cells: groups.map((g) => {
            const rule = rules.find((r) => r.scope === "tier" && r.tier === tier && r.part_group === g.name);
            return { group: g.name, discountPct: rule ? Number(rule.discount_pct) : null };
          }),
        }));
        return {
          grid, groups: groups.map((g) => g.name),
          overrides: rules.filter((r) => r.scope !== "tier").map((r) => ({
            id: r.id, scope: r.scope, customerCode: r.customer_code, partNo: r.part_no,
            group: r.part_group,
            discountPct: r.discount_pct === null ? null : Number(r.discount_pct),
            price: r.price === null ? null : Number(r.price),
            precedence: Number(r.precedence),
          })),
          precedence: PRECEDENCE,
          note: "When more than one rule could apply, the most specific wins. The order is listed above, most specific first.",
        };
      },

      "GET prices/deductions": async (req, _res, q) => {
        u.need(req, "sales.view");
        const cs = await u.customerScope(req);
        const { limit, offset } = u.page(q);
        const rows = await store.query<Record<string, unknown>>(
          `SELECT code, name, tier, rebate_pct, settlement_pct, commission_pct
             FROM customers WHERE status <> 'closed'${cs.clause("code")} ORDER BY name, code LIMIT ? OFFSET ?`,
          [...cs.params, limit, offset],
        );
        return {
          rows: rows.map((r) => ({
            code: r.code, name: r.name, tier: r.tier,
            rebatePct: r.rebate_pct === null ? null : Number(r.rebate_pct),
            settlementPct: r.settlement_pct === null ? null : Number(r.settlement_pct),
            commissionPct: r.commission_pct === null ? null : Number(r.commission_pct),
            totalPct: (Number(r.rebate_pct ?? 0) + Number(r.settlement_pct ?? 0) + Number(r.commission_pct ?? 0)) || null,
            link: u.link("customer", String(r.code), String(r.name)),
          })),
          total: rows.length,
        };
      },

      "GET prices/history": async (req, _res, q) => {
        u.need(req, "sales.view");
        const partNo = u.str(q.partNo);
        if (!partNo) bad("Choose a part first.");
        const rows = await store.query<Record<string, unknown>>(
          "SELECT id, at, field, old_value, new_value, by_name FROM price_history WHERE part_no = ? ORDER BY at DESC LIMIT 100", [partNo]);
        return {
          rows: rows.map((r) => ({
            id: r.id, at: r.at, field: r.field,
            oldValue: r.old_value === null ? null : Number(r.old_value),
            newValue: r.new_value === null ? null : Number(r.new_value),
            byName: r.by_name,
          })),
          total: rows.length,
          empty: rows.length === 0 ? "No price change has been recorded for this part yet." : null,
        };
      },

      "POST prices": async (req) => {
        u.needAny(req, ["data.manage", "settings.manage"]);
        const b = (req.body ?? {}) as { partNo?: unknown; field?: unknown; value?: unknown };
        const partNo = V.optStr(b.partNo, "Part", { max: 80 });
        const field = V.optStr(b.field, "Price", { max: 40 });
        if (!partNo || !field) bad("Choose a part and which price to set.");
        const col = ({ listPrice: "list_price", tradePrice: "trade_price", cost: "cost", coreCharge: "core_charge" } as Record<string, string>)[field];
        if (!col) bad("That is not a price we hold.");
        if (col === "cost" && !u.can(req, "cost.view")) bad("You do not have access to change costs.", 403);
        /* A price is money: a number, not negative, not absurd. NaN used to be
           stored as is, and Postgres keeps 'NaN' in a double quite happily. */
        const value = V.num(b.value, "The price", { min: 0, max: 1e9 });
        const old = await store.one<Record<string, unknown>>(`SELECT ${col} AS v FROM parts WHERE part_no = ?`, [partNo]);
        if (!old) bad("We could not find that part.", 404);
        await store.tx(async (t) => {
          await t.run(`UPDATE parts SET ${col} = ? WHERE part_no = ?`, [value, partNo]);
          await t.run(
            "INSERT INTO price_history (part_no, at, field, old_value, new_value, by_name) VALUES (?, ?, ?, ?, ?, ?)",
            [partNo, Date.now(), field, old.v === null || old.v === undefined ? null : Number(old.v), value, req.user.name],
          );
        });
        return { ok: true, message: "Price saved, and the change is kept in the part's history." };
      },

      "PUT prices/deductions": async (req) => {
        u.needAny(req, ["crm.edit", "settings.manage"]);
        const b = (req.body ?? {}) as { customerCode?: unknown; rebatePct?: unknown; settlementPct?: unknown; commissionPct?: unknown };
        const code = V.optStr(b.customerCode, "Customer", { max: 80 });
        if (!code) bad("Choose a customer first.");
        if (!(await u.customerVisible(req, code))) bad("You do not have access to that customer.", 403);
        const pct = (x: unknown, label: string) => V.optNum(x, label, { min: 0, max: 100 });
        const rebate = pct(b.rebatePct, "The rebate");
        const settlement = pct(b.settlementPct, "The settlement discount");
        const commission = pct(b.commissionPct, "The commission");
        const r = await store.run(
          "UPDATE customers SET rebate_pct = ?, settlement_pct = ?, commission_pct = ? WHERE code = ?",
          [rebate, settlement, commission, code],
        );
        if (r.changes === 0) bad("We could not find that customer.", 404);
        return { ok: true, message: "Saved." };
      },
    },

    idem: ["POST prices"],
  };
};
