/** me, roles, people, scope. §16.3 rule 4: the FIRST line of every handler
 *  that needs one is the permission check. */
import type { Ctx, ModuleDef, Req } from "../types.ts";
import { PERMISSIONS, PERMISSION_LABELS, ROLE_PERMISSIONS, SENSITIVE_PERMISSIONS } from "../../lib/sx/constants.ts";
import { hashPassword, revokeSessions } from "../session.ts";
import { normalisePhone } from "../otp.ts";

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  const scopeLabel = async (req: Req): Promise<{ scoped: boolean; label: string }> => {
    const s = req.user.scope;
    const bits: string[] = [];
    if (s.regions?.length) bits.push(`${s.regions.join(", ")} ${s.regions.length === 1 ? "region" : "regions"}`);
    if (s.locations?.length) {
      const rows = await store.query<{ name: string }>(
        `SELECT name FROM locations WHERE code IN (${s.locations.map(() => "?").join(",")})`, s.locations,
      );
      bits.push(rows.map((r) => r.name).join(", ") || s.locations.join(", "));
    }
    if (s.customers?.length) bits.push(`${s.customers.length} customers`);
    return bits.length === 0
      ? { scoped: false, label: "Everything" }
      : { scoped: true, label: bits.join(" · ") };
  };

  return {
    action: "rbac",
    routes: {
      /* The one route with no permission check: it IS the permission answer. */
      "GET me": async (req) => {
        const cfg = await store.settings();
        const { scoped, label } = await scopeLabel(req);
        const companyName = cfg["branding.companyName"] ?? "Al Amoudi Auto Spare Parts LLC";
        const aiKey = await store.one<{ value: string | null }>(
          "SELECT value FROM settings WHERE key = ?", ["ai.apiKey"],
        );
        const twoFa = await store.one<{ two_factor_enabled: number }>(
          "SELECT two_factor_enabled FROM users WHERE id = ?", [req.user.id],
        );
        const required = (cfg["security.twoFactorRoles"] ?? "").split(",").filter(Boolean);
        return {
          id: req.user.id,
          name: req.user.name,
          email: req.user.email,
          role: req.user.role,
          roleLabel: req.user.roleLabel,
          permissions: req.user.permissions,
          scope: req.user.scope,
          scoped,
          scopeLabel: label,
          via: req.user.via,
          company: {
            name: companyName,
            productName: cfg["branding.productName"] ?? "Al Amoudi Control Center",
            currency: cfg["general.currency"] ?? "AED",
            demo: companyName.trim().toUpperCase().startsWith("DEMO"),
          },
          brand: {
            brand: cfg["branding.brand"] ?? "#076633",
            brandInk: cfg["branding.brandInk"] ?? "#FFED00",
            brandDeep: cfg["branding.brandDeep"] ?? "#005C2C",
          },
          twoFactorRequired: required.includes(req.user.role),
          twoFactorEnabled: Number(twoFa?.two_factor_enabled ?? 0) === 1,
          aiConfigured: Boolean(aiKey?.value),
        };
      },

      "GET rbac/permissions": async (req) => {
        u.need(req, "users.manage");
        return {
          rows: PERMISSIONS.map((p) => ({
            key: p,
            label: PERMISSION_LABELS[p] ?? p,
            sensitive: SENSITIVE_PERMISSIONS.has(p),
          })),
          total: PERMISSIONS.length,
        };
      },

      "GET rbac/roles": async (req) => {
        u.need(req, "users.manage");
        const rows = await store.query<{ key: string; label: string; built_in: number; permissions: string }>(
          "SELECT key, label, built_in, permissions FROM roles ORDER BY built_in DESC, label",
        );
        const counts = await store.query<{ role: string; n: number }>(
          "SELECT role, COUNT(*) AS n FROM users WHERE active = 1 GROUP BY role",
        );
        const byRole = new Map(counts.map((c) => [c.role, Number(c.n)]));
        return {
          rows: rows.map((r) => ({
            key: r.key,
            label: r.label,
            builtIn: r.built_in === 1,
            permissions: r.permissions.split(",").filter(Boolean),
            people: byRole.get(r.key) ?? 0,
          })),
          total: rows.length,
        };
      },

      "GET rbac/people": async (req) => {
        u.need(req, "users.manage");
        const { limit, offset } = u.page(req.query);
        const rows = await store.query<{
          id: number; email: string; name: string; role: string; active: number;
          two_factor_enabled: number; locked_until: number | null; last_seen_at: number | null;
          ai_app_access: number; phone: string | null;
        }>(
          `SELECT id, email, name, role, active, two_factor_enabled, locked_until, last_seen_at, ai_app_access, phone
             FROM users ORDER BY name LIMIT ? OFFSET ?`, [limit, offset],
        );
        const scopes = await store.query<{ user_id: number; kind: string; value: string }>(
          "SELECT user_id, kind, value FROM user_scope",
        );
        const total = await store.one<{ n: number }>("SELECT COUNT(*) AS n FROM users");
        return {
          rows: rows.map((r) => ({
            id: r.id,
            name: r.name,
            email: r.email,
            role: r.role,
            active: r.active === 1,
            twoFactorEnabled: r.two_factor_enabled === 1,
            lockedUntil: r.locked_until,
            lastSeenAt: r.last_seen_at,
            aiAppAccess: r.ai_app_access === 1,
            phone: r.phone,
            scope: {
              regions: scopes.filter((s) => s.user_id === r.id && s.kind === "region").map((s) => s.value),
              locations: scopes.filter((s) => s.user_id === r.id && s.kind === "location").map((s) => s.value),
              customers: scopes.filter((s) => s.user_id === r.id && s.kind === "customer").map((s) => s.value),
            },
            link: u.link("person", String(r.id), r.name),
          })),
          total: Number(total?.n ?? 0),
        };
      },

      "POST rbac/people": async (req) => {
        u.need(req, "users.manage");
        const b = (req.body ?? {}) as { name?: string; email?: string; role?: string };
        const name = u.str(b.name);
        const email = u.str(b.email)?.toLowerCase() ?? null;
        const role = u.str(b.role);
        if (!name) bad("Enter the person's name.");
        if (!email || !email.includes("@")) bad("Enter a working email address for the invitation.");
        if (!role || !ROLE_PERMISSIONS[role]) bad("Choose a role for this person.");

        /* nobody can grant more access than they have */
        const theirs = new Set(req.user.permissions);
        const granting = ROLE_PERMISSIONS[role as string];
        const tooMuch = granting.filter((p) => !theirs.has(p));
        if (tooMuch.length > 0) {
          bad(`You cannot give someone access you do not have yourself: ${tooMuch.map((p) => PERMISSION_LABELS[p] ?? p).join(", ")}.`, 403);
        }

        const exists = await store.one("SELECT id FROM users WHERE email = ?", [email]);
        if (exists) bad("Somebody already uses that email address.", 409);

        const { hash, salt } = hashPassword(`invite-${Date.now()}`);
        const r = await store.run(
          `INSERT INTO users (email, name, role, password_hash, password_salt, active, created_at)
           VALUES (?, ?, ?, ?, ?, 1, ?) ${store.dialect === "postgres" ? "RETURNING id" : ""}`,
          [email, name, role, hash, salt, Date.now()],
        );
        return { id: r.lastId, invited: true, message: `${name} has been invited. They have no password yet: add their mobile number and they can sign in with a code, then choose a password.` };
      },

      "PUT rbac/people": async (req) => {
        u.need(req, "users.manage");
        const b = (req.body ?? {}) as {
          id?: number; action?: string; role?: string; active?: boolean;
          scope?: { regions?: string[]; locations?: string[]; customers?: string[] };
        };
        const id = u.int(b.id);
        if (!id) bad("Choose a person first.");
        if (id === req.user.id && (b.role || b.scope)) {
          bad("You cannot change your own role or your own access.", 403);
        }
        const person = await store.one<{ id: number; name: string }>("SELECT id, name FROM users WHERE id = ?", [id]);
        if (!person) bad("We could not find that person.", 404);

        switch (b.action) {
          case "unlock":
            await store.run("UPDATE users SET locked_until = NULL, failed_attempts = 0 WHERE id = ?", [id]);
            return { ok: true, message: `${person.name} can sign in again.` };
          case "reset-two-step":
            await store.run("UPDATE users SET two_factor_secret = NULL, two_factor_enabled = 0 WHERE id = ?", [id]);
            return { ok: true, message: `${person.name} will set up two-step sign-in again next time.` };
          case "set-phone": {
            const raw = u.str((b as { phone?: string }).phone);
            const phone = raw ? normalisePhone(raw) : null;
            if (raw && !phone) bad("Enter the mobile number with its country code, like +971 50 123 4567.");
            if (phone && await store.one("SELECT id FROM users WHERE phone = ? AND id <> ?", [phone, id])) {
              bad("Somebody else already signs in with that number.", 409);
            }
            await store.run("UPDATE users SET phone = ? WHERE id = ?", [phone, id]);
            return { ok: true, message: phone ? `${person.name} can now sign in with a code sent to ${phone}.` : `${person.name} no longer has a sign-in number.` };
          }
          case "sign-out-everywhere":
            await revokeSessions(ctx, id);
            return { ok: true, message: `${person.name} has been signed out on every device.` };
          case "switch-off":
            await store.run("UPDATE users SET active = 0 WHERE id = ?", [id]);
            await revokeSessions(ctx, id);
            return { ok: true, message: `${person.name} can no longer sign in.` };
          case "switch-on":
            await store.run("UPDATE users SET active = 1 WHERE id = ?", [id]);
            return { ok: true, message: `${person.name} can sign in again.` };
          default:
            break;
        }

        if (b.role) {
          const theirs = new Set(req.user.permissions);
          const tooMuch = (ROLE_PERMISSIONS[b.role] ?? []).filter((p) => !theirs.has(p));
          if (tooMuch.length) bad("You cannot give someone access you do not have yourself.", 403);
          await store.run("UPDATE users SET role = ? WHERE id = ?", [b.role, id]);
        }
        if (b.scope) {
          await store.run("DELETE FROM user_scope WHERE user_id = ?", [id]);
          for (const [kind, values] of Object.entries(b.scope)) {
            for (const value of values ?? []) {
              await store.run("INSERT INTO user_scope (user_id, kind, value) VALUES (?, ?, ?)",
                [id, kind.replace(/s$/, ""), value]);
            }
          }
        }
        return { ok: true, message: `${person.name} has been updated.` };
      },

      "PUT rbac/roles": async (req) => {
        u.need(req, "users.manage");
        const b = (req.body ?? {}) as { key?: string; label?: string; permissions?: string[] };
        const key = u.str(b.key);
        if (!key) bad("Choose a role first.");
        const perms = (b.permissions ?? []).filter((p) => (PERMISSIONS as readonly string[]).includes(p));
        const theirs = new Set(req.user.permissions);
        const tooMuch = perms.filter((p) => !theirs.has(p));
        if (tooMuch.length) bad("You cannot give a role access you do not have yourself.", 403);

        const existing = await store.one<{ permissions: string; built_in: number }>(
          "SELECT permissions, built_in FROM roles WHERE key = ?", [key],
        );
        const before = new Set((existing?.permissions ?? "").split(",").filter(Boolean));
        const after = new Set(perms);
        const gives = [...after].filter((p) => !before.has(p));
        const takes = [...before].filter((p) => !after.has(p));

        await store.run(
          `INSERT INTO roles (key, label, built_in, permissions) VALUES (?, ?, 0, ?)
           ON CONFLICT (key) DO UPDATE SET label = excluded.label, permissions = excluded.permissions`,
          [key, u.str(b.label) ?? key, perms.join(",")],
        );
        return {
          ok: true,
          gives: gives.map((p) => PERMISSION_LABELS[p] ?? p),
          takes: takes.map((p) => PERMISSION_LABELS[p] ?? p),
          message: `Saved. ${gives.length} added, ${takes.length} removed.`,
        };
      },
    },

    idem: ["POST rbac/people"],

    api: {
      /** Other modules ask here rather than re-reading the scope themselves. */
      async locationCodes(req: Req) {
        const s = await u.locationScope(req);
        return s.codes;
      },
    },
  };
};
