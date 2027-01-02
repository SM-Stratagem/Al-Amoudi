/** One search box for the whole product: parts, customers, suppliers and
 *  people. Each kind is asked of its own list route, as the person searching,
 *  so the permission and the company limit are that route's own and nothing
 *  here can show more than the page it links to would. */
import type { Ctx, ModuleDef } from "../types.ts";
import { featuresOff, pageOff } from "../../lib/domain/features.ts";

const PER_KIND = 5;
/* Whoever can open at least one of the lists below. Each list still checks
   its own permission; somebody with none of these searches pages only. */
const SEARCH_PERMS = ["stock.view", "sales.view", "shipments.view", "shipments.edit", "settings.manage", "hr.view"];

interface Hit { title: string; detail: string | null; href: string }
interface Kind {
  key: string; label: string; path: string; query: Record<string, string>;
  hit: (r: Record<string, unknown>) => Hit;
}

const enc = encodeURIComponent;
const KINDS: Kind[] = [
  { key: "parts", label: "Parts", path: "parts/list", query: { tab: "all" },
    hit: (r) => ({ title: String(r.partNo), detail: (r.name as string | null) ?? null, href: `/dashboard/parts/${enc(String(r.partNo))}` }) },
  { key: "customers", label: "Customers", path: "accounts/list", query: {},
    hit: (r) => ({ title: String(r.name), detail: String(r.code), href: `/dashboard/customers/${enc(String(r.code))}` }) },
  { key: "suppliers", label: "Suppliers", path: "suppliers/list", query: {},
    hit: (r) => ({ title: String(r.name), detail: String(r.code), href: `/dashboard/suppliers/${enc(String(r.code))}` }) },
  { key: "people", label: "People", path: "hr/people", query: {},
    hit: (r) => ({ title: String(r.name), detail: [r.code, r.locationCode].filter(Boolean).join(" · ") || null, href: `/dashboard/hr?tab=people&person=${enc(String(r.code))}` }) },
];

export default (ctx: Ctx): ModuleDef => {
  const bad: (msg: string, status?: number) => never = ctx.bad;
  return {
    action: "search",
    routes: {
      "GET search": async (req, _res, q) => {
        ctx.u.needAny(req, SEARCH_PERMS);
        const term = (q.q ?? "").trim();
        if (term.length < 2) return { term, groups: [] };
        if (term.length > 80) bad("That is longer than anything we could find.");
        /* resolved at call time: the gateway is what loads this module */
        const { handle } = await import("../gateway.ts");
        const off = featuresOff(await ctx.store.settings());
        const groups = await Promise.all(KINDS.map(async (k) => {
          /* its page is switched off, so a hit would open nothing */
          if (pageOff(k.hit({}).href.split("?")[0], off)) return null;
          const r = await handle({ method: "GET", path: k.path, query: { ...k.query, q: term, limit: String(PER_KIND) }, body: null, user: req.user, headers: {} });
          /* not this person's to see: the kind is left out, not an error */
          if (r.status !== 200) return null;
          const body = r.body as { rows?: Array<Record<string, unknown>>; total?: number };
          const rows = (body.rows ?? []).slice(0, PER_KIND);
          return rows.length ? { key: k.key, label: k.label, total: Number(body.total ?? rows.length), hits: rows.map(k.hit) } : null;
        }));
        return { term, groups: groups.filter(Boolean) };
      },
    },
  };
};
