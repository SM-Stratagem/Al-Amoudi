/** §6 Priority lists — recalculated whenever data arrives. Each has its own
 *  permission, severity and a Create task that refuses duplicates. */
import type { Ctx, ModuleDef, Req } from "../types.ts";
import { hasAnyData, kindLabel, overCreditLimitSql, reorderNowSql } from "../measures.ts";
import { featuresOff } from "../../lib/domain/features.ts";

export interface ListDef {
  key: string; label: string; perm: string[]; help: string;
  /** The feature it lists (lib/domain/features.ts): switched off, the list goes too. */
  feature?: string;
  columns: Array<{ key: string; label: string; numeric?: boolean }>;
}

export const LISTS: ListDef[] = [
  { key: "reorder_now", feature: "ordering", label: "Reorder now", perm: ["replenishment.view"],
    help: "Parts that will run out before a new order can arrive.",
    columns: [
      { key: "partNo", label: "Part" }, { key: "locationName", label: "Where" },
      { key: "onHand", label: "On hand", numeric: true }, { key: "onOrder", label: "On order", numeric: true },
      { key: "suggestedQty", label: "Suggested", numeric: true }, { key: "runsOutOn", label: "Runs out" },
      { key: "arrivesOn", label: "Arrives" }, { key: "reason", label: "What to do" }] },
  { key: "branch_stockout", feature: "stock", label: "Stores running empty", perm: ["sales.view", "stock.view"],
    help: "Main stores and branches with a high share of their parts empty.",
    columns: [
      { key: "name", label: "Store" }, { key: "atRisk", label: "Parts at risk", numeric: true },
      { key: "monthlyDemand", label: "Demand a month", numeric: true }, { key: "worst", label: "Worst parts" }] },
  { key: "lost_sales", feature: "lostsales", label: "Lost sales (recorded)", perm: ["sales.view"],
    help: "Requests the counter could not fill.",
    columns: [
      { key: "key", label: "Part" }, { key: "locationName", label: "Store" },
      { key: "requests", label: "Requests", numeric: true }, { key: "units", label: "Units", numeric: true },
      { key: "reason", label: "Why" }, { key: "repeats", label: "Asked again", numeric: true }] },
  { key: "overstock", feature: "stock", label: "Overstock & slow movers", perm: ["sales.view", "replenishment.view"],
    help: "Stock that will take too long to sell.",
    columns: [
      { key: "partNo", label: "Part" }, { key: "locationName", label: "Where" },
      { key: "weeks", label: "Weeks left", numeric: true }, { key: "onHand", label: "Units", numeric: true },
      { key: "excess", label: "Excess over need", numeric: true }] },
  { key: "eo", feature: "stock", label: "E&O candidates", perm: ["stock.view"],
    help: "Excess and obsolete stock worth acting on.",
    columns: [
      { key: "partNo", label: "Part" }, { key: "locationName", label: "Where" },
      { key: "unitsOver180", label: "Over 180 days", numeric: true }, { key: "lastDemandOn", label: "Last demand" },
      { key: "action", label: "What to do" }] },
  { key: "late_shipments", feature: "shipments", label: "Late shipments", perm: ["shipments.view"],
    help: "Orders past the date we work out for them.",
    columns: [
      { key: "ref", label: "Shipment" }, { key: "supplierName", label: "Supplier" },
      { key: "eta", label: "Was due" }, { key: "daysLate", label: "Days late", numeric: true },
      { key: "stage", label: "Stage" }] },
  { key: "cores", feature: "returns", label: "Cores outstanding", perm: ["sales.view"],
    help: "Old units customers still owe us against a reman part.",
    columns: [
      { key: "name", label: "Customer" }, { key: "partNo", label: "Part" },
      { key: "due", label: "Cores due", numeric: true },
      { key: "daysOutstanding", label: "Days outstanding", numeric: true },
      { key: "value", label: "Value", numeric: true }] },
  { key: "over_credit", feature: "credit", label: "Customers over their credit limit", perm: ["sales.view"],
    help: "Open accounts whose balance is above their credit limit. The same count as Today and the credit book.",
    columns: [
      { key: "name", label: "Customer" }, { key: "creditLimit", label: "Limit", numeric: true },
      { key: "creditUsed", label: "Exposure", numeric: true },
      { key: "overdueValue", label: "Overdue", numeric: true }, { key: "ownerName", label: "Owner" }] },
  { key: "unmatched", label: "Unmatched items", perm: ["data.manage", "data.upload"],
    help: "Codes from a source we could not match to a part.",
    columns: [
      { key: "source", label: "Source" }, { key: "externalCode", label: "Their code" },
      { key: "description", label: "Described as" }, { key: "units", label: "Units not counted", numeric: true }] },
  { key: "overdue_tasks", feature: "tasks", label: "Overdue tasks", perm: ["tasks.work", "tasks.viewall"],
    help: "Work past its due date.",
    columns: [
      { key: "title", label: "Task" }, { key: "assigneeName", label: "Person" },
      { key: "daysOverdue", label: "Days overdue", numeric: true }] },
];

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  type Row = Record<string, unknown> & { id: string; severity: string };

  const on = (def: ListDef | undefined, cfg: Record<string, string>) => !def?.feature || !featuresOff(cfg).includes(def.feature);

  async function build(req: Req, key: string, search: string | null): Promise<Row[]> {
    const cfg = await store.settings();
    /* here, so the analyst's suggestions and the automatic tasks stop with the page */
    if (!on(LISTS.find((l) => l.key === key), cfg)) return [];
    const scope = await u.locationScope(req);
    const cs = await u.customerScope(req);
    const today = ctx.todayIso();
    const n = (k: string, d: number) => Number(cfg[k] ?? d);

    const sev = (critical: boolean, high: boolean) => (critical ? "critical" : high ? "high" : "medium");

    switch (key) {
      case "reorder_now": {
        const rows = await store.query<Record<string, unknown>>(
          `SELECT pl.part_no, pl.location_code, l.name AS location_name, pl.on_hand, pl.on_order,
                  pl.suggested_qty, pl.cover_days, pl.runs_out_on, pl.arrives_on, pl.reason, pl.urgency,
                  pl.mode, p.name
             FROM plan_lines pl JOIN locations l ON l.code = pl.location_code
             JOIN parts p ON p.part_no = pl.part_no
            WHERE ${reorderNowSql("pl")}${scope.clause("pl.location_code")}
            ORDER BY pl.cover_days NULLS LAST LIMIT 600`, scope.params);
        return rows.map((r) => ({
          id: `${r.part_no}|${r.location_code}`,
          partNo: r.part_no, name: r.name,
          locationCode: r.location_code, locationName: r.location_name,
          onHand: r.on_hand === null ? null : Number(r.on_hand),
          onOrder: Number(r.on_order ?? 0),
          suggestedQty: Number(r.suggested_qty),
          coverDays: r.cover_days === null ? null : Number(r.cover_days),
          runsOutOn: r.runs_out_on, arrivesOn: r.arrives_on, reason: r.reason, mode: r.mode,
          severity: r.urgency === "critical" ? "critical" : r.urgency === "high" ? "high" : "medium",
          link: u.link("part", String(r.part_no), String(r.part_no)),
        }));
      }
      case "branch_stockout": {
        /* Main stores sell over the counter as well as branches, so both
           are measured; MARS has nothing but a main store. */
        const rows = await store.query<{ code: string; name: string; kind: string; total: number; empty: number; demand: number }>(
          `SELECT l.code, l.name, l.kind, COUNT(*) AS total,
                  SUM(CASE WHEN COALESCE(sl.on_hand,0) <= 0 THEN 1 ELSE 0 END) AS empty,
                  0 AS demand
             FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
            WHERE l.kind IN ('store','branch') AND l.active = 1 AND sl.carries = 1${scope.clause("sl.location_code")}
            GROUP BY l.code, l.name, l.kind`, scope.params);
        const demand = await store.query<{ location_code: string; units: number }>(
          `SELECT location_code, SUM(units) AS units FROM fact_month
            WHERE month >= ?${scope.clause("location_code")} GROUP BY location_code`,
          [(await u.demandMonths(3))[0], ...scope.params]);
        const { divisor } = await u.demandSpan(3);
        const demandBy = new Map(demand.map((d) => [d.location_code, Number(d.units) / divisor]));
        const worst = await store.query<{ location_code: string; part_no: string }>(
          `SELECT sl.location_code, sl.part_no FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
            WHERE l.kind IN ('store','branch') AND sl.carries = 1 AND COALESCE(sl.on_hand,0) <= 0${scope.clause("sl.location_code")}
            LIMIT 2000`, scope.params);
        return rows.map((r) => {
          const share = Number(r.total) > 0 ? (Number(r.empty) / Number(r.total)) * 100 : 0;
          return {
            id: r.code, code: r.code, name: `${r.name} · ${kindLabel(r.kind)}`,
            atRisk: Number(r.empty), carried: Number(r.total), sharePct: share,
            monthlyDemand: demandBy.get(r.code) ?? null,
            worst: worst.filter((w) => w.location_code === r.code).slice(0, 3).map((w) => w.part_no).join(", "),
            severity: sev(share >= n("priority.stockoutCriticalPct", 20), share >= n("priority.stockoutHighPct", 10)),
            link: u.link("location", r.code, r.name),
          };
        }).filter((r) => r.atRisk > 0).sort((a, b) => b.sharePct - a.sharePct);
      }
      case "lost_sales": {
        const rows = await store.query<Record<string, unknown>>(
          `SELECT COALESCE(ls.part_no, ls.free_text) AS key, ls.location_code, l.name AS location_name,
                  COUNT(*) AS requests, SUM(ls.qty) AS units, ls.reason
             FROM lost_sales ls JOIN locations l ON l.code = ls.location_code
            WHERE ls.month >= ?${scope.clause("ls.location_code")}
            GROUP BY COALESCE(ls.part_no, ls.free_text), ls.location_code, l.name, ls.reason
            ORDER BY 4 DESC LIMIT 400`, [u.monthsBack(3)[0], ...scope.params]);
        return rows.map((r) => ({
          /* one part can be lost at one store for two reasons: two rows */
          id: `${r.key}|${r.location_code}|${r.reason ?? ""}`,
          key: r.key, locationCode: r.location_code, locationName: r.location_name,
          requests: Number(r.requests), units: Number(r.units), reason: r.reason,
          repeats: Number(r.requests),
          severity: sev(Number(r.requests) >= 6, Number(r.requests) >= 3),
          link: u.link("lostsale", String(r.key), String(r.key)),
        }));
      }
      case "overstock": {
        const overWeeks = n("priority.overstockWeeks", 26);
        const rows = await store.query<Record<string, unknown>>(
          `SELECT sl.part_no, p.name, sl.location_code, l.name AS location_name, sl.on_hand,
                  (SELECT SUM(f.units) FROM fact_month f WHERE f.part_no = sl.part_no
                    AND f.location_code = sl.location_code AND f.month >= ?) AS recent
             FROM stock_lines sl JOIN locations l ON l.code = sl.location_code
             JOIN parts p ON p.part_no = sl.part_no
            WHERE l.active = 1 AND l.tracked_balance = 1 AND COALESCE(sl.on_hand,0) > 0${scope.clause("sl.location_code")}
            ORDER BY sl.on_hand * COALESCE(p.cost, 0) DESC, sl.part_no
            LIMIT 20000`, [(await u.demandMonths(3))[0], ...scope.params]);
        const { divisor } = await u.demandSpan(3);
        return rows.map((r) => {
          const monthly = r.recent === null ? null : Number(r.recent) / divisor;
          const weeks = monthly && monthly > 0 ? Number(r.on_hand) / (monthly / 4.345) : null;
          if (weeks === null || weeks < overWeeks) return null;
          const need = monthly ? monthly * 3 : 0;
          return {
            id: `${r.part_no}|${r.location_code}`,
            partNo: r.part_no, name: r.name,
            locationCode: r.location_code, locationName: r.location_name,
            onHand: Number(r.on_hand), weeks,
            excess: Math.max(0, Number(r.on_hand) - need),
            severity: sev(weeks > overWeeks * 2, weeks > overWeeks * 1.4),
            link: u.link("part", String(r.part_no), String(r.part_no)),
          };
        }).filter((x): x is NonNullable<typeof x> => x !== null)
          .sort((a, b) => b.excess - a.excess).slice(0, 300);
      }
      case "eo": {
        const rows = await store.query<Record<string, unknown>>(
          `SELECT sa.part_no, p.name, p.status, sa.location_code, l.name AS location_name,
                  SUM(sa.units) AS old_units, sl.last_demand_on
             FROM stock_age sa
             JOIN locations l ON l.code = sa.location_code
             JOIN parts p ON p.part_no = sa.part_no
             LEFT JOIN stock_lines sl ON sl.part_no = sa.part_no AND sl.location_code = sa.location_code
            WHERE sa.bucket IN ('181-365','365+') AND l.active = 1${scope.clause("sa.location_code")}
            GROUP BY sa.part_no, p.name, p.status, sa.location_code, l.name, sl.last_demand_on
            ORDER BY 6 DESC LIMIT 300`, scope.params);
        return rows.map((r) => ({
          id: `${r.part_no}|${r.location_code}`,
          partNo: r.part_no, name: r.name,
          locationCode: r.location_code, locationName: r.location_name,
          unitsOver180: Number(r.old_units),
          lastDemandOn: r.last_demand_on,
          action: String(r.status) === "nla" || String(r.status) === "obsolete" ? "Scrap or discount" : "Transfer or discount",
          severity: sev(String(r.status) === "nla", Number(r.old_units) > 50),
          link: u.link("part", String(r.part_no), String(r.part_no)),
        }));
      }
      case "late_shipments": {
        const rows = await store.query<Record<string, unknown>>(
          `SELECT s.ref, s.supplier_code, sup.name AS supplier_name, s.eta, s.stage, s.mode
             FROM shipments s LEFT JOIN suppliers sup ON sup.code = s.supplier_code
            WHERE s.eta IS NOT NULL AND s.eta < ? AND s.stage <> 'received'
            ORDER BY s.eta LIMIT 200`, [today]);
        const crit = n("priority.lateShipmentCriticalDays", 14);
        return rows.map((r) => {
          const late = u.daysBetween(String(r.eta), today);
          return {
            id: String(r.ref), ref: r.ref,
            supplierCode: r.supplier_code, supplierName: r.supplier_name,
            eta: r.eta, daysLate: late, stage: r.stage, mode: r.mode,
            severity: sev(late >= crit, late >= 5),
            link: u.link("shipment", String(r.ref), String(r.ref)),
          };
        });
      }
      case "cores": {
        const crit = n("priority.coreOutstandingDays", 60);
        const rows = await store.query<Record<string, unknown>>(
          `SELECT co.customer_code, c.name, co.part_no, SUM(co.due_qty - co.returned_qty) AS due,
                  MIN(co.sold_on) AS oldest, SUM((co.due_qty - co.returned_qty) * COALESCE(co.core_charge,0)) AS value
             FROM cores co JOIN customers c ON c.code = co.customer_code
            WHERE co.due_qty > co.returned_qty${cs.clause("co.customer_code")}
            GROUP BY co.customer_code, c.name, co.part_no ORDER BY 6 DESC LIMIT 300`, cs.params);
        return rows.map((r) => {
          const days = u.daysBetween(String(r.oldest), today);
          return {
            id: `${r.customer_code}|${r.part_no}`,
            customerCode: r.customer_code, name: r.name, partNo: r.part_no,
            due: Number(r.due), daysOutstanding: days, value: Number(r.value ?? 0),
            severity: sev(days >= crit, days >= crit / 2),
            link: u.link("customer", String(r.customer_code), String(r.name)),
          };
        });
      }
      case "over_credit": {
        /* The one definition of "over their credit limit" (server/measures.ts),
           so this list is the same accounts Today and the credit book count.
           It used to start at nine-tenths of the limit, and so named ten more
           customers than the figure beside it. */
        const rows = await store.query<Record<string, unknown>>(
          `SELECT c.code, c.name, c.credit_limit, c.credit_used, c.overdue_value, usr.name AS owner_name
             FROM customers c LEFT JOIN users usr ON usr.id = c.owner_user
            WHERE ${overCreditLimitSql("c")}${cs.clause("c.code")}
            ORDER BY (c.credit_used - c.credit_limit) DESC LIMIT 200`, cs.params);
        return rows.map((r) => ({
          id: String(r.code), code: r.code, name: r.name,
          creditLimit: Number(r.credit_limit), creditUsed: Number(r.credit_used),
          overdueValue: r.overdue_value === null ? null : Number(r.overdue_value),
          ownerName: r.owner_name,
          /* over the limit AND money overdue is the one to ring first */
          severity: r.overdue_value !== null && Number(r.overdue_value) > 0 ? "critical" : "high",
          link: u.link("customer", String(r.code), String(r.name)),
        }));
      }
      case "unmatched": {
        const rows = await store.query<Record<string, unknown>>(
          `SELECT id, source, external_code, description, units, suggested_part, confidence, first_seen
             FROM unmatched_items WHERE matched_part IS NULL
            ORDER BY CASE WHEN units IS NULL THEN 1 ELSE 0 END, units DESC, id
            LIMIT 300`);
        return rows.map((r) => ({
          id: String(r.id), source: r.source, externalCode: r.external_code,
          /* An upload that never said how many is not an upload of nought. */
          description: r.description, units: r.units === null ? null : Number(r.units),
          suggestedPart: r.suggested_part,
          confidence: r.confidence === null ? null : Number(r.confidence),
          severity: r.units !== null && Number(r.units) > 100 ? "high" : "medium",
          link: u.link("import", String(r.id), String(r.external_code)),
        }));
      }
      case "overdue_tasks": {
        const mine = !u.can(req, "tasks.viewall");
        const rows = await store.query<Record<string, unknown>>(
          `SELECT t.id, t.title, t.due_on, t.priority, usr.name AS assignee_name
             FROM tasks t LEFT JOIN users usr ON usr.id = t.assignee
            WHERE t.due_on < ? AND t.status NOT IN ('done','cancelled')${mine ? " AND t.assignee = ?" : ""}
            ORDER BY t.due_on LIMIT 200`, mine ? [today, req.user.id] : [today]);
        const crit = n("priority.taskOverdueDays", 7);
        return rows.map((r) => {
          const days = u.daysBetween(String(r.due_on), today);
          return {
            id: String(r.id), title: r.title, assigneeName: r.assignee_name,
            daysOverdue: days, priority: r.priority,
            severity: sev(days >= crit, days >= 2),
            link: u.link("task", String(r.id), String(r.title)),
          };
        });
      }
      default:
        bad("That is not a list we know.", 404);
    }
    void search;
    return [];
  }

  /** A row id is the React key on the page and the subject of "Create
   *  task", so it must be unique. Two rows that would share one (the same
   *  part at the same store, aged two ways) get a numbered suffix. */
  function uniqueIds<T extends { id: string }>(rows: T[]): T[] {
    const seen = new Map<string, number>();
    return rows.map((r) => {
      const n = seen.get(r.id) ?? 0;
      seen.set(r.id, n + 1);
      return n === 0 ? r : { ...r, id: `${r.id}#${n + 1}` };
    });
  }

  /** Whether the feed a list is drawn from holds anything at all, so an
   *  empty list on an empty database says "no data yet" and never "that is
   *  the good outcome". */
  async function listHasData(req: Req, key: string): Promise<boolean> {
    const any = async (sql: string) => Number((await store.one<{ n: number }>(sql))?.n ?? 0) > 0;
    switch (key) {
      case "reorder_now": return any("SELECT COUNT(*) AS n FROM plan_lines");
      case "branch_stockout": case "overstock": case "eo": return hasAnyData(u, req, "stock_lines");
      case "lost_sales": return hasAnyData(u, req, "lost_sales");
      case "late_shipments": return any("SELECT COUNT(*) AS n FROM shipments");
      case "cores": return any("SELECT COUNT(*) AS n FROM cores");
      case "over_credit": return any("SELECT COUNT(*) AS n FROM customers WHERE credit_limit IS NOT NULL");
      case "unmatched": return any("SELECT COUNT(*) AS n FROM imports");
      case "overdue_tasks": return any("SELECT COUNT(*) AS n FROM tasks");
      default: return false;
    }
  }

  function allowed(req: Req, def: ListDef) {
    return def.perm.some((p) => u.can(req, p));
  }

  return {
    action: "priority",
    routes: {
      "GET priority/lists": async (req) => {
        u.need(req, "dashboard.view");
        const out: Array<Record<string, unknown>> = [];
        for (const def of LISTS) {
          if (!allowed(req, def) || !on(def, await store.settings())) continue;
          const rows = uniqueIds(await build(req, def.key, null));
          out.push({
            key: def.key, label: def.label, help: def.help,
            hasData: rows.length > 0 || await listHasData(req, def.key),
            total: rows.length,
            critical: rows.filter((r) => (r as { severity?: string }).severity === "critical").length,
            high: rows.filter((r) => (r as { severity?: string }).severity === "high").length,
          });
        }
        return { rows: out, total: out.length, asOf: ctx.todayIso(), source: "computed" };
      },

      "GET priority/list": async (req, _res, q) => {
        u.need(req, "dashboard.view");
        const key = u.str(q.list);
        const def = LISTS.find((l) => l.key === key);
        if (!def) bad("Choose a list first.");
        if (!allowed(req, def)) bad("You do not have access to this list.", 403);
        if (!on(def, await store.settings())) bad(`"${def.label}" goes with a feature that is switched off.`, 403);
        const { limit, offset } = u.page(q);
        let rows = uniqueIds(await build(req, def.key, u.str(q.q)));
        const hasData = rows.length > 0 || await listHasData(req, def.key);
        const search = u.str(q.q);
        if (search) {
          const needle = search.toLowerCase();
          rows = rows.filter((r) => JSON.stringify(r).toLowerCase().includes(needle));
        }
        const severity = u.str(q.severity);
        if (severity) rows = rows.filter((r) => (r as { severity?: string }).severity === severity);
        return {
          key: def.key, label: def.label, help: def.help, columns: def.columns,
          hasData,
          rows: rows.slice(offset, offset + limit),
          total: rows.length,
          counts: {
            critical: rows.filter((r) => (r as { severity?: string }).severity === "critical").length,
            high: rows.filter((r) => (r as { severity?: string }).severity === "high").length,
            medium: rows.filter((r) => (r as { severity?: string }).severity === "medium").length,
          },
          asOf: ctx.todayIso(), source: "computed",
        };
      },
    },

    api: { build, LISTS },
  };
};
