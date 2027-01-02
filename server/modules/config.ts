/** §8 Settings — the whole surface, with Reset to standard and a history. */
import type { Ctx, ModuleDef } from "../types.ts";
import { SETTING_BY_KEY, SETTING_DEFS, SETTING_GROUPS } from "../settings-defaults.ts";

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  const isSecret = (key: string) => SETTING_BY_KEY[key]?.type === "secret";

  /* Ranges that matter for safety, beyond "a number". The rest of the
     numeric settings are counts, days, percentages and money: none of them
     is ever negative, and a percentage stops at 100. */
  const RANGES: Record<string, [number, number]> = {
    "security.passwordLength": [8, 128],
    "security.lockoutAttempts": [1, 100],
    "security.lockoutMinutes": [1, 1440],
    "security.sessionHours": [1, 720],
    "messaging.codeLength": [4, 10],
    "messaging.codeMinutes": [1, 1440],
    "messaging.codeMaxTries": [1, 20],
    "messaging.resendSeconds": [0, 3600],
    "messaging.maxPerHour": [1, 100],
  };

  /* Messaging holds the keys that send codes to people's phones. It is the
     platform administrator's, set up in /admin → Messages, like the rest of
     the console: an owner with settings.manage reads it but does not change it.
     The feature switches are the same. */
  const ADMIN_ONLY = (key: string) => key.startsWith("messaging.") || key.startsWith("feature.");

  /** The value as it will be stored, or a 400 naming the setting. */
  function settingValue(key: string, value: unknown): string | null {
    const def = SETTING_BY_KEY[key];
    const label = `"${def.label}"`;
    if (value === null) return null;
    if (typeof value === "object") bad(`${label} must be a single value, not a list or a group.`);
    const text = String(value).trim();
    switch (def.type) {
      case "number": {
        if (text === "") bad(`${label} needs a number.`);
        const n = Number(text);
        if (!Number.isFinite(n)) bad(`${label} must be a number.`);
        const [min, max] = RANGES[key] ?? [0, def.unit === "%" ? 100 : 1e12];
        if (n < min || n > max) bad(`${label} must be between ${min} and ${max.toLocaleString("en-GB")}.`);
        return String(n);
      }
      case "bool": {
        if (["1", "true", "on"].includes(text)) return "1";
        if (["0", "false", "off", ""].includes(text)) return "0";
        return bad(`${label} is on or off.`);
      }
      case "select": {
        const options = (def.options ?? []).map((o) => o.value);
        if (options.length && !options.includes(text)) bad(`${label} must be one of the choices offered.`);
        return text;
      }
      case "list":
        if (text.length > 2_000) bad(`${label} is too long.`);
        return text.split(",").map((x) => x.trim()).filter(Boolean).join(",");
      case "secret":
        if (text.length > 4_000) bad(`${label} is too long.`);
        return text;
      default:
        if (text.length > 2_000) bad(`${label} is too long. Keep it under 2,000 characters.`);
        return text;
    }
  }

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
        const b = (req.body ?? {}) as { values?: unknown };
        if (!b.values || typeof b.values !== "object" || Array.isArray(b.values)) bad("Nothing to save.");
        const values = b.values as Record<string, unknown>;
        const keys = Object.keys(values);
        if (keys.length === 0) bad("Nothing to save.");
        if (keys.length > 200) bad("Too many settings at once. Save them a group at a time.");
        const unknown = keys.filter((k) => !SETTING_BY_KEY[k]);
        if (unknown.length) bad(`We do not hold a setting called ${unknown[0]}.`);
        if (keys.some(ADMIN_ONLY)) u.need(req, "platform.admin");

        /* Every value is checked against what its setting is BEFORE anything
           is written, so a save of five values either saves all five or
           none. A setting that is not what it claims was not cosmetic:
           passwordLength "abc" made `length < NaN` false and let any password
           through, and lockoutAttempts "abc" switched the lockout off. */
        const clean: Array<[string, string | null]> = [];
        for (const key of keys) {
          const value = values[key];
          /* a secret of undefined means "leave it alone" */
          if (isSecret(key) && value === undefined) continue;
          clean.push([key, settingValue(key, value)]);
        }

        const { encrypt } = await import("../crypto.ts");
        const before = await store.settings();
        const now = Date.now();
        await store.tx(async (t) => {
          for (const [key, value] of clean) {
            const next = isSecret(key) && value !== null && value !== "" ? encrypt(value) : value;
            await t.run(
              `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
               ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
              [key, next, now, req.user.id]);
            await t.run(
              "INSERT INTO setting_history (key, old_value, new_value, at, by_user, by_name) VALUES (?, ?, ?, ?, ?, ?)",
              [key, before[key] ?? null, next, now, req.user.id, req.user.name]);
          }
        });
        store.invalidateSettings();
        const changed = clean.length;
        /* a mail domain set or changed: everyone gets an address on it */
        let mailNote = "";
        if (clean.some(([k]) => k === "email.mailDomain")) {
          const { mailDomainChanged } = await import("../mailbox.ts");
          const out = await mailDomainChanged(store, before["email.mailDomain"] ?? null);
          if (out.given || out.moved) {
            mailNote = ` ${out.given ? `${out.given} ${out.given === 1 ? "person was" : "people were"} given a mailbox` : ""}`
              + `${out.given && out.moved ? "; " : ""}${out.moved ? `${out.moved} ${out.moved === 1 ? "address" : "addresses"} moved to the new domain` : ""}.`;
          }
        }
        /* a lead-time or class change must re-plan */
        if (keys.some((k) => k.startsWith("shipping.") || k.startsWith("planning.") || k.startsWith("reorder.") || k.startsWith("parts."))) {
          ctx.markDirty();
        }
        return { ok: true, changed, message: `${changed} ${changed === 1 ? "setting" : "settings"} saved.${mailNote}` };
      },

      "POST settings/reset": async (req) => {
        u.need(req, "settings.manage");
        const b = (req.body ?? {}) as { key?: string };
        const key = u.str(b.key);
        if (!key || !SETTING_BY_KEY[key]) bad("Choose a setting first.");
        if (ADMIN_ONLY(key)) u.need(req, "platform.admin");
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
      "GET branding": async (_req, _res, q) => {
        const cfg = await store.settings();
        /* The chosen company's own colours and marks win over the group
           settings. Unauthenticated — the sign-in page calls this before
           anybody is signed in — so it reads the requested company directly
           rather than through a scope, and shows the group when none is
           asked for. There is nothing private here: a name, a logo and
           three colours. */
        const picked = u.str(q.company) ?? "";
        const company = await store.one<{
          name: string; brand: string | null; brand_ink: string | null; brand_deep: string | null;
          logo_url: string | null; mark_url: string | null; currency: string | null;
        }>("SELECT name, brand, brand_ink, brand_deep, logo_url, mark_url, currency FROM companies WHERE code = ? AND active = 1",
          [picked || "ESSAY"]).catch(() => undefined);

        const name = company?.name ?? cfg["branding.companyName"] ?? "ESSAY Group (Retail Division)";
        /* Read by anybody, signed in or not, so it carries nothing but the
           brand. It once also carried a shared demo password. */
        return {
          companyName: name,
          productName: cfg["branding.productName"] ?? "ESSAY Control Center",
          brand: company?.brand ?? cfg["branding.brand"] ?? "#DA3B36",
          brandInk: company?.brand_ink ?? cfg["branding.brandInk"] ?? "#FFFFFF",
          brandDeep: company?.brand_deep ?? cfg["branding.brandDeep"] ?? "#A8241F",
          logoUrl: company?.logo_url ?? cfg["branding.logoUrl"] ?? null,
          markUrl: company?.mark_url ?? cfg["branding.markUrl"] ?? null,
          hideVendor: (cfg["branding.hideVendor"] ?? "0") === "1",
          currency: company?.currency ?? cfg["general.currency"] ?? "AED",
        };
      },
    },

    idem: ["POST settings/reset"],
  };
};
