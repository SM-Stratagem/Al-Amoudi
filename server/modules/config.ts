/** §8 Settings — the whole surface, with Reset to standard and a history. */
import type { Ctx, ModuleDef } from "../types.ts";
import { SETTING_BY_KEY, SETTING_DEFS, SETTING_GROUPS } from "../settings-defaults.ts";

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  const isSecret = (key: string) => SETTING_BY_KEY[key]?.type === "secret";

  return {
    action: "config",
    routes: {
      "GET settings": async (req, _res, q) => {
        u.need(req, "settings.manage");
        const values = await store.settings();
        const group = u.str(q.group);
        const defs = group ? SETTING_DEFS.filter((d) => d.group === group) : SETTING_DEFS;
        return {
          groups: SETTING_GROUPS,
          rows: defs.map((d) => ({
            key: d.key, group: d.group, label: d.label, help: d.help, type: d.type,
            options: d.options ?? null, unit: d.unit ?? null,
            readBy: d.readBy,
            default: d.default,
            /* a secret is never sent back to the browser */
            value: isSecret(d.key) ? null : values[d.key] ?? d.default,
            hasValue: isSecret(d.key) ? Boolean(values[d.key]) : undefined,
            isDefault: isSecret(d.key) ? false : (values[d.key] ?? d.default) === d.default,
            sensitive: d.sensitive ?? false,
          })),
          total: defs.length,
        };
      },

      "PUT settings": async (req) => {
        u.need(req, "settings.manage");
        const b = (req.body ?? {}) as { values?: Record<string, string | number | boolean | null> };
        const values = b.values ?? {};
        const keys = Object.keys(values);
        if (keys.length === 0) bad("Nothing to save.");
        const unknown = keys.filter((k) => !SETTING_BY_KEY[k]);
        if (unknown.length) bad(`We do not hold a setting called ${unknown[0]}.`);

        let changed = 0;
        for (const [key, value] of Object.entries(values)) {
          /* a secret of undefined means "leave it alone" */
          if (isSecret(key) && value === undefined) continue;
          if (isSecret(key) && value !== null && value !== "") {
            const { encrypt } = await import("../crypto.ts");
            await store.setSetting(key, encrypt(String(value)), req.user);
          } else {
            await store.setSetting(key, value, req.user);
          }
          changed++;
        }
        /* a lead-time or class change must re-plan */
        if (keys.some((k) => k.startsWith("shipping.") || k.startsWith("planning.") || k.startsWith("reorder.") || k.startsWith("parts."))) {
          ctx.markDirty();
        }
        return { ok: true, changed, message: `${changed} ${changed === 1 ? "setting" : "settings"} saved.` };
      },

      "POST settings/reset": async (req) => {
        u.need(req, "settings.manage");
        const b = (req.body ?? {}) as { key?: string };
        const key = u.str(b.key);
        if (!key || !SETTING_BY_KEY[key]) bad("Choose a setting first.");
        await store.setSetting(key, SETTING_BY_KEY[key].default, req.user);
        return { ok: true, message: `"${SETTING_BY_KEY[key].label}" is back to the standard value.` };
      },

      "GET settings/history": async (req, _res, q) => {
        u.need(req, "settings.manage");
        const key = u.str(q.key);
        const rows = await store.query<Record<string, unknown>>(
          `SELECT id, key, old_value, new_value, at, by_name FROM setting_history
            ${key ? "WHERE key = ?" : ""} ORDER BY at DESC LIMIT 100`, key ? [key] : [],
        );
        return {
          rows: rows.map((r) => ({
            id: r.id, key: r.key,
            label: SETTING_BY_KEY[String(r.key)]?.label ?? String(r.key),
            oldValue: isSecret(String(r.key)) ? "(hidden)" : r.old_value,
            newValue: isSecret(String(r.key)) ? "(hidden)" : r.new_value,
            at: r.at, byName: r.by_name,
          })),
          total: rows.length,
        };
      },

      /** Branding is read on every request to colour the chrome. */
      "GET branding": async () => {
        const cfg = await store.settings();
        const name = cfg["branding.companyName"] ?? "Al Amoudi Auto Spare Parts LLC";
        const demo = name.trim().toUpperCase().startsWith("DEMO");
        return {
          companyName: name,
          productName: cfg["branding.productName"] ?? "Al Amoudi Control Center",
          brand: cfg["branding.brand"] ?? "#076633",
          brandInk: cfg["branding.brandInk"] ?? "#FFED00",
          brandDeep: cfg["branding.brandDeep"] ?? "#005C2C",
          logoUrl: cfg["branding.logoUrl"] || null,
          markUrl: cfg["branding.markUrl"] || null,
          hideVendor: (cfg["branding.hideVendor"] ?? "0") === "1",
          demo,
          currency: cfg["general.currency"] ?? "AED",
          /* The shared demo password is shown on the sign-in page ONLY when the
             company is a demo one. It is never committed: the launcher
             generates it per machine, and the hosted demo takes it from an
             environment variable. */
          demoPassword: demo ? process.env.PF_DEMO_PASSWORD ?? null : null,
        };
      },
    },

    idem: ["POST settings/reset"],
  };
};
