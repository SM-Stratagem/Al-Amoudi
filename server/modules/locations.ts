/** §6 Locations and the source-of-truth rules. Every page, export and AI
 *  answer follows these rules, and every figure shows which source it used. */
import type { Ctx, ModuleDef } from "../types.ts";
import type { Querier } from "../db.ts";

export const KIND_LABEL: Record<string, string> = {
  store: "Main store", branch: "Branch", van: "Van", internal: "Internal hold", cdc: "Distribution centre",
};

const SOURCES = [
  { value: "erp", label: "ERP" },
  { value: "crm", label: "CRM" },
  { value: "file", label: "File import" },
  { value: "default", label: "The company default" },
];

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  const KINDS = ["store", "branch", "van", "internal"];
  const KIND_HINT = "A location is a main store, a branch, a van or an internal hold.";

  /* Strict readers: a value that is the wrong shape is a 400 with a reason,
     never a 500 from the database and never silently stored. */
  const text = (v: unknown, label: string, max: number): string | null => {
    if (v === undefined || v === null || v === "") return null;
    if (typeof v !== "string") bad(`${label} should be text.`);
    const t = v.trim();
    if (t.length > max) bad(`${label} can be ${max} characters at most.`);
    return t === "" ? null : t;
  };
  /* u.int truncates, and a latitude that loses its decimals puts the
     shop in the sea. Coordinates are read as the numbers they are. */
  const coord = (v: unknown, lo: number, hi: number): number | null => {
    if (v === undefined || v === null || v === "") return null;
    const x = Number(v);
    if (!Number.isFinite(x) || x < lo || x > hi) bad("That is not a coordinate we can place.");
    return x;
  };
  const isoDay = (v: unknown, label: string): string | null => {
    const t = text(v, label, 10);
    if (t === null) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(t) || Number.isNaN(Date.parse(`${t}T00:00:00Z`))) bad(`${label} should be a date, YYYY-MM-DD.`);
    return t;
  };
  /* Wisdom's code for the store: letters, digits and the few marks codes use. */
  const erpCode = (v: unknown): string | null => {
    const t = text(v, "The ERP code", 32);
    if (t !== null && !/^[A-Za-z0-9][A-Za-z0-9 ._\/-]*$/.test(t)) bad("An ERP code is letters, numbers, spaces, dots, dashes and slashes.");
    return t;
  };

  /**
   * One main store per company. Stock is replenished into the main store and
   * a branch's demand rolls up to it, so two would split one company's
   * figures between them. Asked inside the write's transaction.
   */
  async function checkOneMain(q: Querier, companyCode: string, exceptCode: string | null): Promise<void> {
    const other = await q.one<{ code: string; name: string }>(
      `SELECT code, name FROM locations WHERE company_code = ? AND kind = 'store' AND active = 1${exceptCode ? " AND code <> ?" : ""} LIMIT 1`,
      exceptCode ? [companyCode, exceptCode] : [companyCode]);
    if (other) bad(`${other.name} (${other.code}) is already this company's main store. Make this one a branch, or change that one first.`, 409);
  }

  async function checkErpCode(q: Querier, companyCode: string, code: string | null, exceptCode: string | null): Promise<void> {
    if (!code) return;
    const other = await q.one<{ code: string }>(
      `SELECT code FROM locations WHERE company_code = ? AND erp_code = ?${exceptCode ? " AND code <> ?" : ""} LIMIT 1`,
      exceptCode ? [companyCode, code, exceptCode] : [companyCode, code]);
    if (other) bad(`${other.code} already has the ERP code ${code}. Each store in a company needs its own.`, 409);
  }

  return {
    action: "locations",
    routes: {
      "GET locations/list": async (req, _res, q) => {
        u.needAny(req, ["settings.manage", "stock.view"]);
        const scope = await u.locationScope(req);
        const kind = u.str(q.kind);
        const region = u.str(q.region);
        const where: string[] = [];
        const params: Array<string | number> = [];
        if (kind) { where.push("kind = ?"); params.push(kind); }
        if (region) { where.push("region = ?"); params.push(region); }
        const clause = where.length ? ` AND ${where.join(" AND ")}` : "";

        const rows = await store.query<Record<string, unknown>>(
          `SELECT * FROM locations WHERE 1 = 1${clause}${scope.clause("code")} ORDER BY kind, code`,
          [...params, ...scope.params],
        );
        const cfg = await store.settings();
        const defaultSource = cfg["feeds.defaultSource"] ?? "erp";

        return {
          rows: rows.map((r) => ({
            code: r.code, name: r.name, companyCode: r.company_code, kind: r.kind, internalKind: r.internal_kind,
            /* The stored kinds stay 'store' and 'branch'; people say main store. */
            kindLabel: KIND_LABEL[String(r.kind)] ?? String(r.kind),
            erpCode: r.erp_code ?? null,
            region: r.region, statedRegion: r.stated_region, city: r.city,
            lat: r.lat === null ? null : Number(r.lat), lng: r.lng === null ? null : Number(r.lng),
            currency: r.currency, timezone: r.timezone,
            isHub: Number(r.is_hub) === 1,
            tracked: Number(r.tracked_balance) === 1,
            reportDay: r.report_day, openedOn: r.opened_on, suppliesFrom: r.supplies_from,
            active: Number(r.active) === 1,
            stoppedReportingOn: r.stopped_reporting_on,
            sources: {
              stock: r.source_stock ?? defaultSource,
              sales: r.source_sales ?? defaultSource,
              returns: r.source_returns ?? defaultSource,
            },
            allowFallback: Number(r.allow_fallback) === 1,
            regionMismatch: r.stated_region !== null && r.stated_region !== r.region,
            link: u.link("location", String(r.code), String(r.name)),
          })),
          total: rows.length,
          sources: SOURCES,
          defaultSource,
          regions: (cfg["regions.list"] ?? "").split(",").filter(Boolean),
          asOf: ctx.todayIso(), source: "erp",
        };
      },

      /** Open a new shop. The group adds one every couple of years and
       *  nobody should have to wait for a deployment to see it. */
      "POST locations/one": async (req) => {
        u.need(req, "settings.manage");
        const b = (req.body ?? {}) as Record<string, unknown>;
        const code = (text(b.code, "The code", 16) ?? "").toUpperCase();
        const name = text(b.name, "The name", 80);
        const companyCode = text(b.companyCode, "The company", 16);
        const kind = text(b.kind, "The kind", 16) ?? "branch";
        if (!code) bad("Give the location a short code, the one the ERP uses.");
        if (!/^[A-Z0-9][A-Z0-9-]{1,15}$/.test(code)) {
          bad("A code is 2 to 16 characters: letters, numbers and hyphens.");
        }
        if (!name) bad("Give the location a name.");
        if (!companyCode) bad("Say which company it trades under.");
        if (!KINDS.includes(kind)) bad(KIND_HINT);
        const company = await store.one("SELECT code FROM companies WHERE code = ? AND active = 1 AND kind = 'company'", [companyCode]);
        if (!company) bad("We do not hold a company with that code.");
        const suppliesFrom = text(b.suppliesFrom, "Supplied by", 16);
        const erp = erpCode(b.erpCode);
        const values = [
          code, companyCode, name, kind,
          text(b.region, "The emirate", 60) ?? "Sharjah", text(b.city, "The area", 60),
          coord(b.lat, -90, 90), coord(b.lng, -180, 180),
          (text(b.currency, "The currency", 3) ?? "AED").toUpperCase(), "Asia/Dubai",
          b.trackedBalance === false ? 0 : 1,
          isoDay(b.openedOn, "Opened on"), suppliesFrom, erp,
        ];

        await store.tx(async (t) => {
          const clash = await t.one("SELECT code FROM locations WHERE code = ?", [code]);
          if (clash) bad(`${code} is already in use. Codes have to be unique, because every figure hangs off them.`, 409);
          if (suppliesFrom) {
            const parent = await t.one("SELECT code FROM locations WHERE code = ? AND active = 1", [suppliesFrom]);
            if (!parent) bad("We do not hold a location with that supplying code.");
          }
          if (kind === "store") await checkOneMain(t, companyCode, null);
          await checkErpCode(t, companyCode, erp, null);
          await t.run(
            `INSERT INTO locations
               (code, company_code, name, kind, region, city, lat, lng, currency, timezone,
                is_hub, tracked_balance, opened_on, supplies_from, erp_code, active,
                source_stock, source_sales, source_returns, allow_fallback)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 1, 'erp', 'erp', 'erp', 1)`,
            values);
        });

        /* A shop with no shelf answers "not tracked" everywhere until the
           first stock file lands, which is correct and worth saying out
           loud rather than leaving somebody to wonder. */
        return {
          ok: true, code,
          message: `${name} added. It will read as empty until its first stock and sales files arrive.`,
        };
      },

      "PUT locations/one": async (req) => {
        u.need(req, "settings.manage");
        const b = (req.body ?? {}) as Record<string, unknown>;
        const code = text(b.code, "The code", 16);
        if (!code) bad("Choose a location first.");
        const sourceValues = SOURCES.map((x) => x.value);
        const flag = (v: unknown, label: string): number => {
          if (typeof v === "boolean") return v ? 1 : 0;
          if (v === 0 || v === 1) return v;
          return bad(`${label} is a yes or a no.`);
        };
        const source = (v: unknown, label: string): string | null => {
          const t = text(v, label, 16);
          if (t !== null && !sourceValues.includes(t)) bad(`${label} is one of: ${SOURCES.map((x) => x.label).join(", ")}.`);
          return t;
        };
        const readers: Record<string, [string, (v: unknown) => string | number | null]> = {
          name: ["name", (v) => text(v, "The name", 80) ?? bad("A location needs a name.")],
          companyCode: ["company_code", (v) => text(v, "The company", 16) ?? bad("Say which company it trades under.")],
          kind: ["kind", (v) => { const k = text(v, "The kind", 16); if (!k || !KINDS.includes(k)) bad(KIND_HINT); return k; }],
          region: ["region", (v) => text(v, "The emirate", 60)],
          city: ["city", (v) => text(v, "The area", 60)],
          lat: ["lat", (v) => coord(v, -90, 90)],
          lng: ["lng", (v) => coord(v, -180, 180)],
          currency: ["currency", (v) => text(v, "The currency", 3)?.toUpperCase() ?? null],
          reportDay: ["report_day", (v) => {
            if (v === null || v === "" || v === undefined) return null;
            const d = Number(v);
            if (!Number.isInteger(d) || d < 1 || d > 7) bad("The report day is 1 (Monday) to 7 (Sunday).");
            return d;
          }],
          openedOn: ["opened_on", (v) => isoDay(v, "Opened on")],
          suppliesFrom: ["supplies_from", (v) => text(v, "Supplied by", 16)],
          trackedBalance: ["tracked_balance", (v) => flag(v, "Tracked balance")],
          active: ["active", (v) => flag(v, "Open")],
          sourceStock: ["source_stock", (v) => source(v, "Stock comes from")],
          sourceSales: ["source_sales", (v) => source(v, "Sales come from")],
          sourceReturns: ["source_returns", (v) => source(v, "Returns come from")],
          allowFallback: ["allow_fallback", (v) => flag(v, "Labelled fallback")],
          erpCode: ["erp_code", (v) => erpCode(v)],
        };
        const sets: string[] = [];
        const params: Array<string | number | null> = [];
        const next: Record<string, string | number | null> = {};
        for (const [key, [col, read]] of Object.entries(readers)) {
          if (!(key in b)) continue;
          const v = read(b[key]);
          sets.push(`${col} = ?`);
          params.push(v);
          next[col] = v;
        }
        if (sets.length === 0) bad("Nothing to change.");

        await store.tx(async (t) => {
          const was = await t.one<{ company_code: string; kind: string; active: number; erp_code: string | null }>(
            "SELECT company_code, kind, active, erp_code FROM locations WHERE code = ?", [code]);
          if (!was) bad("We do not hold a location with that code.", 404);
          const companyCode = String(next.company_code ?? was.company_code);
          if ("company_code" in next) {
            const exists = await t.one("SELECT code FROM companies WHERE code = ? AND active = 1 AND kind = 'company'", [companyCode]);
            if (!exists) bad("We do not hold a company with that code.");
          }
          if (next.supplies_from) {
            if (next.supplies_from === code) bad("A location cannot supply itself.");
            const parent = await t.one("SELECT code FROM locations WHERE code = ? AND active = 1", [next.supplies_from]);
            if (!parent) bad("We do not hold a location with that supplying code.");
          }
          const kind = String(next.kind ?? was.kind);
          const active = Number(next.active ?? was.active);
          if (kind === "store" && active === 1) await checkOneMain(t, companyCode, code);
          await checkErpCode(t, companyCode, "erp_code" in next ? (next.erp_code as string | null) : was.erp_code, code);
          await t.run(`UPDATE locations SET ${sets.join(", ")} WHERE code = ?`, [...params, code]);
        });
        return { ok: true, message: "Saved." };
      },

      /** Set the source rules for every location in a region. Preview first. */
      "POST locations/source-rules": async (req) => {
        u.need(req, "settings.manage");
        const b = (req.body ?? {}) as { region?: string; stock?: string; sales?: string; returns?: string; apply?: boolean };
        const region = u.str(b.region);
        if (!region) bad("Choose a region first.");
        const affected = await store.query<{ code: string; name: string; source_stock: string | null; source_sales: string | null }>(
          "SELECT code, name, source_stock, source_sales FROM locations WHERE region = ? AND active = 1", [region],
        );
        if (!b.apply) {
          return {
            preview: true,
            rows: affected.map((a) => ({
              code: a.code, name: a.name,
              stockFrom: a.source_stock, stockTo: b.stock ?? a.source_stock,
              salesFrom: a.source_sales, salesTo: b.sales ?? a.source_sales,
            })),
            total: affected.length,
            message: `This would change ${u.count(affected.length, "location")} in ${region}. Nothing has been saved yet.`,
          };
        }
        const sets: string[] = [];
        const params: Array<string | null> = [];
        if (b.stock) { sets.push("source_stock = ?"); params.push(b.stock); }
        if (b.sales) { sets.push("source_sales = ?"); params.push(b.sales); }
        if (b.returns) { sets.push("source_returns = ?"); params.push(b.returns); }
        if (sets.length === 0) bad("Choose at least one source to set.");
        params.push(region);
        const r = await store.run(`UPDATE locations SET ${sets.join(", ")} WHERE region = ?`, params);
        return { ok: true, changed: r.changes, message: `${r.changes} locations in ${region} updated.` };
      },

      /** Many locations at once, from a sheet. Every row is checked before
       *  any is written, and they are written together or not at all. */
      "POST locations/import": async (req) => {
        u.need(req, "settings.manage");
        const b = (req.body ?? {}) as { rows?: unknown };
        if (!Array.isArray(b.rows) || b.rows.length === 0) bad("Nothing to import.");
        if (b.rows.length > 500) bad("Import 500 locations at most at a time.");
        const companies = new Set((await store.query<{ code: string }>(
          "SELECT code FROM companies WHERE active = 1 AND kind = 'company'")).map((r) => r.code));

        const rows = (b.rows as unknown[]).map((raw, i) => {
          const line = `Row ${i + 1}`;
          if (!raw || typeof raw !== "object" || Array.isArray(raw)) bad(`${line} is not a location.`);
          const r = raw as Record<string, unknown>;
          const code = (text(r.code, `${line}: the code`, 16) ?? "").toUpperCase();
          if (!/^[A-Z0-9][A-Z0-9-]{1,15}$/.test(code)) bad(`${line}: a code is 2 to 16 characters, letters, numbers and hyphens.`);
          const name = text(r.name, `${line}: the name`, 80);
          if (!name) bad(`${line}: give ${code} a name.`);
          const companyCode = (text(r.companyCode ?? r.company_code ?? r.company, `${line}: the company`, 16) ?? "").toUpperCase();
          if (!companyCode) bad(`${line}: say which company ${code} trades under.`);
          if (!companies.has(companyCode)) bad(`${line}: we do not hold a company with the code ${companyCode}.`);
          const kind = text(r.kind, `${line}: the kind`, 16) ?? "branch";
          if (!KINDS.includes(kind)) bad(`${line}: ${KIND_HINT}`);
          return {
            code, name, companyCode, kind,
            region: text(r.region, `${line}: the emirate`, 60), city: text(r.city, `${line}: the area`, 60),
            currency: (text(r.currency, `${line}: the currency`, 3) ?? "AED").toUpperCase(),
            openedOn: isoDay(r.openedOn ?? r.opened_on, `${line}: opened on`) ?? ctx.todayIso(),
            erp: erpCode(r.erpCode ?? r.erp_code),
          };
        });
        const seen = new Set<string>();
        for (const r of rows) {
          if (seen.has(r.code)) bad(`${r.code} is in the sheet twice.`);
          seen.add(r.code);
        }

        let added = 0, updated = 0;
        await store.tx(async (t) => {
          for (const r of rows) {
            const exists = await t.one<{ company_code: string }>("SELECT company_code FROM locations WHERE code = ?", [r.code]);
            if (exists) {
              if (exists.company_code !== r.companyCode) {
                bad(`${r.code} belongs to ${exists.company_code}. Move it on its own page, not from a sheet.`, 409);
              }
              await checkErpCode(t, r.companyCode, r.erp, r.code);
              await t.run("UPDATE locations SET name = ?, region = ?, city = ?, erp_code = COALESCE(?, erp_code) WHERE code = ?",
                [r.name, r.region, r.city, r.erp, r.code]);
              updated++;
            } else {
              if (r.kind === "store") await checkOneMain(t, r.companyCode, null);
              await checkErpCode(t, r.companyCode, r.erp, null);
              await t.run(
                `INSERT INTO locations (code, company_code, name, kind, region, city, currency, timezone, is_hub,
                                        tracked_balance, report_day, opened_on, erp_code, active,
                                        source_stock, source_sales, source_returns, allow_fallback)
                 VALUES (?, ?, ?, ?, ?, ?, ?, 'Asia/Dubai', 0, 1, 7, ?, ?, 1, 'erp', 'erp', 'erp', 1)`,
                [r.code, r.companyCode, r.name, r.kind, r.region, r.city, r.currency, r.openedOn, r.erp]);
              added++;
            }
          }
        });
        return { ok: true, added, updated, message: `${added} added, ${updated} updated.` };
      },
    },
  };
};
