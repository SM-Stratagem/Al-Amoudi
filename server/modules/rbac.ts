/** me, roles, people, scope. §16.3 rule 4: the FIRST line of every handler
 *  that needs one is the permission check. */
import { sendText } from "../messaging.ts";
import * as V from "../validate.ts";
import type { Ctx, ModuleDef, Req } from "../types.ts";
import { PERMISSIONS, PERMISSION_LABELS, ROLE_PERMISSIONS, SENSITIVE_PERMISSIONS } from "../../lib/sx/constants.ts";
import { hashPassword, newToken, tokenHash } from "../session.ts";
import {
  assertIdentityFree, identityConflict, normalizeEmail, normalizePhone, normalizeUsername,
} from "../identity.ts";

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  const scopeLabel = async (req: Req): Promise<{ scoped: boolean; label: string }> => {
    const s = req.user.scope;
    const bits: string[] = [];
    if (s.companies?.length) {
      const rows = await store.query<{ name: string; short_name: string | null }>(
        `SELECT name, short_name FROM companies WHERE code IN (${s.companies.map(() => "?").join(",")})`, s.companies,
      );
      bits.push(rows.map((r) => r.short_name ?? r.name).join(", ") || s.companies.join(", "));
    }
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

  /* ------------------------------------------------- who may manage whom */

  type ScopeIn = { companies?: string[]; regions?: string[]; locations?: string[]; customers?: string[] };
  const KIND: Record<string, string> = { companies: "company", regions: "region", locations: "location", customers: "customer" };

  /** The scope rows a request describes, with the plural keys mapped properly. */
  const cleanScope = (sc: ScopeIn | undefined) => {
    const out: Array<{ kind: string; value: string }> = [];
    if (sc !== undefined && sc !== null && (typeof sc !== "object" || Array.isArray(sc))) bad("The access to give is not in the right form.");
    for (const [k, vals] of Object.entries(sc ?? {})) {
      const kind = KIND[k];
      if (!kind) continue;
      const list = V.list<unknown>(vals, "The places they may see", { max: 500 });
      for (const v of new Set(list.map((x) => String(x).trim().slice(0, 80)).filter(Boolean))) out.push({ kind, value: v });
    }
    return out;
  };

  const roleTable = async () => {
    const rows = await store.query<{ key: string; label: string; permissions: string }>("SELECT key, label, permissions FROM roles");
    const map = new Map(rows.map((r) => [r.key, { label: r.label, permissions: (r.permissions ?? "").split(",").filter(Boolean) }]));
    for (const [key, perms] of Object.entries(ROLE_PERMISSIONS)) {
      if (!map.has(key)) map.set(key, { label: key, permissions: [...perms] });
    }
    return map;
  };

  /** The locations a set of scope rows reaches; null when it reaches everything. */
  const reachOf = async (rows: Array<{ kind: string; value: string }>): Promise<{ locations: Set<string> | null; customers: string[] | null }> => {
    const of = (k: string) => rows.filter((r) => r.kind === k).map((r) => r.value);
    const companies = of("company"), regions = of("region"), locations = of("location"), customers = of("customer");
    if (companies.length === 0 && regions.length === 0 && locations.length === 0) {
      return { locations: null, customers: customers.length ? customers : null };
    }
    const all = await store.query<{ code: string; company_code: string; region: string | null }>("SELECT code, company_code, region FROM locations");
    const fromCompany = companies.length ? new Set(all.filter((l) => companies.includes(l.company_code)).map((l) => l.code)) : null;
    const narrower = new Set<string>(locations);
    for (const l of all) if (l.region && regions.includes(l.region)) narrower.add(l.code);
    const out = fromCompany === null ? narrower
      : narrower.size === 0 ? fromCompany
      : new Set([...narrower].filter((c) => fromCompany.has(c)));
    return { locations: out, customers: customers.length ? customers : null };
  };

  const actorReach = async (req: Req) => {
    const s = req.user.scope;
    return reachOf([
      ...(s.companies ?? []).map((value) => ({ kind: "company", value })),
      ...(s.regions ?? []).map((value) => ({ kind: "region", value })),
      ...(s.locations ?? []).map((value) => ({ kind: "location", value })),
      ...(s.customers ?? []).map((value) => ({ kind: "customer", value })),
    ]);
  };

  /** Whether a scoped administrator gets to see this person at all. Someone
   *  who sees everything is shown only to people who also see everything. */
  const overlaps = (mine: { locations: Set<string> | null }, theirs: { locations: Set<string> | null }) =>
    mine.locations === null ? true
      : theirs.locations === null ? false
      : [...theirs.locations].some((l) => mine.locations!.has(l));

  const within = (inner: { locations: Set<string> | null }, outer: { locations: Set<string> | null }) =>
    outer.locations === null || (inner.locations !== null && [...inner.locations].every((l) => outer.locations!.has(l)));

  /** Why this administrator may not manage that person, or null when they may. */
  const judge = async (
    req: Req, target: { id: number; role: string },
    roles: Map<string, { label: string; permissions: string[] }>,
    reach: { locations: Set<string> | null }, mine: { locations: Set<string> | null },
  ): Promise<string | null> => {
    if (target.id === req.user.id) return "This is you.";
    const theirs = new Set(req.user.permissions);
    const above = (roles.get(target.role)?.permissions ?? []).filter((p) => !theirs.has(p));
    if (above.length) return "They hold access you do not have, so only someone with at least their access can change them.";
    if (!within(reach, mine)) return "They can see places outside your own access.";
    return null;
  };

  const checkScopeWithin = async (rows: Array<{ kind: string; value: string }>, mine: { locations: Set<string> | null }) => {
    const companies = new Set((await store.query<{ code: string }>("SELECT code FROM companies")).map((c) => c.code));
    const locs = new Set((await store.query<{ code: string }>("SELECT code FROM locations")).map((c) => c.code));
    for (const r of rows) {
      if (r.kind === "company" && !companies.has(r.value)) bad(`We do not know the company ${r.value}.`);
      if (r.kind === "location" && !locs.has(r.value)) bad(`We do not know the location ${r.value}.`);
    }
    const reach = await reachOf(rows);
    if (!within(reach, mine)) bad("You cannot give somebody sight of places you cannot see yourself.", 403);
  };

  /** An employee a login may be linked to: inside the administrator's reach, and not linked to anyone else. */
  const checkEmployee = async (req: Req, code: string, userId: number | null) => {
    const e = await store.one<{ company_code: string; location_code: string | null }>(
      "SELECT company_code, location_code FROM employees WHERE code = ?", [code]);
    if (!e) bad("We do not know that employee.");
    const scope = await u.locationScope(req);
    if (scope.codes !== null) {
      const theirs = await store.query<{ code: string }>("SELECT code FROM locations WHERE company_code = ?", [e.company_code]);
      if (!theirs.some((l) => scope.codes!.includes(l.code))) bad("That employee is at a company you cannot see.", 403);
    }
    const other = await store.one<{ id: number; name: string }>(
      "SELECT id, name FROM users WHERE employee_code = ? AND active = 1", [code]);
    if (other && other.id !== userId) bad(`That employee already signs in as ${other.name}.`, 409);
  };

  /** A temporary password an administrator typed: long enough, not absurd. */
  const temporaryPassword = async (raw: unknown): Promise<string> => {
    if (typeof raw !== "string" || raw === "") bad("Type a temporary password, or leave it empty to make a setup link instead.");
    const min = Math.max(8, Number(await store.setting("security.passwordLength", "10")) || 10);
    if (raw.length < min) bad(`A temporary password needs at least ${min} characters.`);
    if (raw.length > 200) bad("A password can be 200 characters at most.");
    return raw;
  };

  /** This site's own address, from the request, for a link sent by message. */
  const siteOrigin = (h: Record<string, string>): string | null => {
    const fromOrigin = h["origin"];
    if (fromOrigin && /^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(fromOrigin)) return fromOrigin;
    const host = h["x-forwarded-host"] ?? h["host"];
    if (!host || !/^[a-z0-9.-]+(:\d+)?$/i.test(host)) return null;
    const proto = h["x-forwarded-proto"] === "http" || /^(localhost|127\.)/.test(host) ? "http" : "https";
    return `${proto}://${host}`;
  };
  const makeLink = async (userId: number, purpose: "invite" | "reset", by: string, life = 7 * 86_400_000) => {
    const token = newToken();
    await store.run("UPDATE password_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL", [Date.now(), userId]);
    await store.run(
      `INSERT INTO password_tokens (user_id, token_hash, purpose, created_at, expires_at, created_by) VALUES (?, ?, ?, ?, ?, ?)`,
      [userId, tokenHash(token), purpose, Date.now(), Date.now() + life, by]);
    return `/set-password?token=${encodeURIComponent(token)}`;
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
        const twoFa = await store.one<{ two_factor_enabled: number; employee_code: string | null }>(
          "SELECT two_factor_enabled, employee_code FROM users WHERE id = ?", [req.user.id],
        );
        const required = (cfg["security.twoFactorRoles"] ?? "").split(",").filter(Boolean);
        return {
          id: req.user.id,
          name: req.user.name,
          email: req.user.email,
          username: req.user.username,
          phone: req.user.phone,
          mustChangePassword: req.user.mustChangePassword,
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
          /* The menu and the phone bar offer "My workplace" only to somebody
             it has a check-in and a leave balance for. */
          employeeLinked: Boolean(twoFa?.employee_code),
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
        const theirs = new Set(req.user.permissions);
        return {
          rows: rows.map((r) => {
            const perms = (r.permissions ?? "").split(",").filter(Boolean);
            const within = perms.every((p) => theirs.has(p));
            return {
              key: r.key,
              label: r.label,
              builtIn: Number(r.built_in) === 1,
              permissions: perms,
              people: byRole.get(r.key) ?? 0,
              /* Whether this person may hand the role out, and change it. */
              assignable: within,
              editable: within && r.key !== req.user.role,
              why: r.key === req.user.role ? "This is your own role."
                : within ? null : "It holds access you do not have.",
            };
          }),
          total: rows.length,
        };
      },

      "GET rbac/people": async (req) => {
        u.need(req, "users.manage");
        const { limit, offset } = u.page(req.query);
        const all = await store.query<{
          id: number; email: string | null; username: string | null; phone: string | null; phone_verified_at: number | null;
          must_change_password: number; name: string; role: string; active: number;
          two_factor_enabled: number; locked_until: number | null; last_seen_at: number | null;
          ai_app_access: number; employee_code: string | null;
        }>(
          `SELECT id, email, username, phone, phone_verified_at, must_change_password, name, role, active,
                  two_factor_enabled, locked_until, last_seen_at, ai_app_access, employee_code
             FROM users ORDER BY name`,
        );
        const scopes = await store.query<{ user_id: number; kind: string; value: string }>(
          "SELECT user_id, kind, value FROM user_scope",
        );
        const roles = await roleTable();
        const emps = new Map((await store.query<{ code: string; name: string }>("SELECT code, name FROM employees"))
          .map((e) => [e.code, e.name]));
        const mine = await actorReach(req);

        /* A scoped administrator sees the people inside their own reach, and
           nobody whose access runs wider than theirs. */
        const out = [];
        for (const r of all) {
          const reach = await reachOf(scopes.filter((x) => x.user_id === r.id));
          if (!overlaps(mine, reach)) continue;
          const verdict = await judge(req, { id: r.id, role: r.role }, roles, reach, mine);
          const of = (kind: string) => scopes.filter((x) => x.user_id === r.id && x.kind === kind).map((x) => x.value);
          out.push({
            id: r.id,
            name: r.name,
            username: r.username,
            phone: r.phone,
            phoneConfirmed: r.phone_verified_at !== null && r.phone_verified_at !== undefined,
            email: r.email,
            mustChangePassword: Number(r.must_change_password) === 1,
            locked: r.locked_until !== null && Number(r.locked_until) > Date.now(),
            role: r.role,
            roleLabel: roles.get(r.role)?.label ?? r.role,
            active: Number(r.active) === 1,
            twoFactorEnabled: Number(r.two_factor_enabled) === 1,
            lockedUntil: r.locked_until,
            lastSeenAt: r.last_seen_at,
            aiAppAccess: Number(r.ai_app_access) === 1,
            employeeCode: r.employee_code,
            employeeName: r.employee_code ? emps.get(r.employee_code) ?? null : null,
            scope: { companies: of("company"), regions: of("region"), locations: of("location"), customers: of("customer") },
            manageable: verdict === null,
            why: verdict,
            self: r.id === req.user.id,
          });
        }
        return { rows: out.slice(offset, offset + limit), total: out.length };
      },

      "POST rbac/people": async (req) => {
        u.need(req, "users.manage");
        const b = (req.body ?? {}) as {
          name?: string; username?: string; phone?: string; email?: string; password?: string;
          role?: string; scope?: ScopeIn; employeeCode?: string;
        };
        const name = V.optStr(b.name, "The name", { max: 120 });
        if (!name) bad("Enter the person's name.");
        const username = normalizeUsername(b.username);
        const phone = normalizePhone(b.phone);
        const email = normalizeEmail(b.email);
        const role = V.optStr(b.role, "The role", { max: 40 });
        if (!role) bad("Choose a role for this person.");
        /* A temporary password they must change at their first sign-in, or
           none: then they get a one-time link to set their own. */
        const temp = b.password === undefined || b.password === null || b.password === ""
          ? null : await temporaryPassword(b.password);
        const roles = await roleTable();
        const def = roles.get(role);
        if (!def) bad("We do not know that role.");

        /* nobody can grant more access than they have */
        const theirs = new Set(req.user.permissions);
        const tooMuch = def.permissions.filter((p) => !theirs.has(p));
        if (tooMuch.length > 0) {
          bad(`You cannot give someone access you do not have yourself: ${tooMuch.map((p) => PERMISSION_LABELS[p] ?? p).join(", ")}.`, 403);
        }
        await assertIdentityFree(store, { username, phone, email });

        /* A scoped administrator's invitations are held to their own reach:
           with no scope given, the new person gets exactly the companies the
           administrator has, never "everything". */
        const mine = await actorReach(req);
        let rows = cleanScope(b.scope);
        if (rows.length === 0 && mine.locations !== null) {
          rows = (req.user.scope.companies ?? []).map((c) => ({ kind: "company", value: c }));
          if (rows.length === 0) rows = [...mine.locations].map((l) => ({ kind: "location", value: l }));
        }
        await checkScopeWithin(rows, mine);
        const employeeCode = u.str(b.employeeCode);
        if (employeeCode) await checkEmployee(req, employeeCode, null);

        const { hash, salt } = hashPassword(temp ?? newToken());
        /* The person and their scope are one write. A failure between the
           two used to leave a sign-in with NO scope rows, and no scope rows
           means no limit: the narrowest invitation became the widest. */
        let id: number | null;
        try {
          id = await store.tx(async (t) => {
            const r = await t.run(
              `INSERT INTO users (email, username, phone, name, role, password_hash, password_salt, active, created_at,
                                  employee_code, must_change_password)
               VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?) ${store.dialect === "postgres" ? "RETURNING id" : ""}`,
              [email, username, phone, name, role, hash, salt, Date.now(), employeeCode, temp ? 1 : 0],
            );
            if (!r.lastId) throw new Error("the new user's id did not come back");
            for (const row of rows) {
              await t.run("INSERT INTO user_scope (user_id, kind, value) VALUES (?, ?, ?)", [r.lastId, row.kind, row.value]);
            }
            return r.lastId;
          });
        } catch (e) {
          /* Two invitations for one username, or one employee, at the same
             moment: one wins. Which index refused it says which to tell. */
          const conflict = identityConflict(e);
          if (conflict) throw conflict;
          throw e;
        }
        if (temp) {
          return {
            id, username, invited: false, setupPath: null,
            message: `${name} can sign in now as ${username} with the temporary password. They will choose their own the first time.`,
          };
        }
        const setupPath = await makeLink(id, "invite", req.user.name);
        return {
          id, username, invited: true, setupPath,
          message: `${name} can sign in as ${username} once they set a password. Send them the link: it works once, for seven days.`,
        };
      },

      "PUT rbac/people": async (req) => {
        /* One active sign-in per employee (a unique index): a race past
           checkEmployee, or switching on an old sign-in, is a 409, not a 500. */
        const employeeTaken = (e: unknown): never => {
          if (V.isUniqueViolation(e)) bad("That employee already has an active sign-in. Switch the other one off first.", 409);
          throw e;
        };
        u.need(req, "users.manage");
        const b = (req.body ?? {}) as {
          id?: number; action?: string; role?: string; active?: boolean; on?: boolean;
          scope?: ScopeIn; employeeCode?: string | null;
          name?: string; username?: string; phone?: string | null; email?: string | null; password?: string;
        };
        const id = u.int(b.id);
        if (!id) bad("Choose a person first.");
        const person = await store.one<{
          id: number; name: string; role: string; username: string | null; phone: string | null; email: string | null;
        }>("SELECT id, name, role, username, phone, email FROM users WHERE id = ?", [id]);
        if (!person) bad("We could not find that person.", 404);
        const self = id === req.user.id;

        /* Anything done to somebody else needs them to be inside your reach
           and to hold no access you lack. */
        const roles = await roleTable();
        const mine = await actorReach(req);
        if (!self) {
          const reach = await reachOf(await store.query<{ kind: string; value: string }>(
            "SELECT kind, value FROM user_scope WHERE user_id = ?", [id]));
          const verdict = await judge(req, person, roles, reach, mine);
          if (verdict) bad(verdict, 403);
        }
        const selfAllowed = ["sign-out-everywhere"];
        if (self && (b.action ? !selfAllowed.includes(b.action) : true)) {
          bad("You cannot change your own role, access or account from here. Ask another administrator.", 403);
        }

        switch (b.action) {
          case "unlock":
            await store.run("UPDATE users SET locked_until = NULL, failed_attempts = 0 WHERE id = ?", [id]);
            return { ok: true, message: `${person.name} can sign in again.` };
          case "reset-two-step":
            await store.run("UPDATE users SET two_factor_secret = NULL, two_factor_enabled = 0 WHERE id = ?", [id]);
            await store.run("DELETE FROM recovery_codes WHERE user_id = ?", [id]);
            return { ok: true, message: `${person.name} will set up two-step sign-in again next time.` };
          case "sign-out-everywhere":
            await store.run("DELETE FROM sessions WHERE user_id = ?", [id]);
            return { ok: true, message: `${person.name} has been signed out on every device.` };
          case "switch-off":
            await store.run("UPDATE users SET active = 0 WHERE id = ?", [id]);
            await store.run("DELETE FROM sessions WHERE user_id = ?", [id]);
            await store.run("UPDATE password_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL", [Date.now(), id]);
            return { ok: true, message: `${person.name} can no longer sign in.` };
          case "switch-on":
            await store.run("UPDATE users SET active = 1 WHERE id = ?", [id]).catch(employeeTaken);
            return { ok: true, message: `${person.name} can sign in again.` };
          case "set-password": {
            /* A temporary password, typed by the administrator and told to
               the person: they choose their own at their next sign-in. */
            const temp = await temporaryPassword(b.password);
            const { hash, salt } = hashPassword(temp);
            await store.tx(async (t) => {
              await t.run(
                `UPDATE users SET password_hash = ?, password_salt = ?, must_change_password = 1,
                        failed_attempts = 0, locked_until = NULL WHERE id = ?`, [hash, salt, id]);
              await t.run("DELETE FROM sessions WHERE user_id = ?", [id]);
              await t.run("UPDATE password_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL", [Date.now(), id]);
            });
            return {
              ok: true,
              message: `${person.name} can sign in${person.username ? ` as ${person.username}` : ""} with the temporary password. They will choose their own then, and have been signed out everywhere.`,
            };
          }
          case "reset-link": {
            const setupPath = await makeLink(id, "reset", req.user.name, 86_400_000);
            return { ok: true, setupPath, message: `A link for ${person.name} to set a new password. It works once, for one day.` };
          }
          case "send-link": {
            /* The setup or reset link, sent to their phone by WhatsApp or SMS,
               for people email does not reach. The link is also handed back,
               so it can be passed on by hand if the message does not arrive. */
            if (!person.phone) bad(`${person.name} has no phone number yet. Add one first.`);
            const setupPath = await makeLink(id, "reset", req.user.name);
            const origin = siteOrigin(req.headers);
            const url = origin ? `${origin}${setupPath}` : setupPath;
            const product = String(await store.setting("branding.productName", "the control centre") ?? "the control centre");
            const sent = await sendText(ctx, {
              userId: id, phone: person.phone, purpose: "link", url,
              text: `${person.name}, set your password for ${product}${person.username ? ` (your username is ${person.username})` : ""}: ${url} — the link works once, for seven days.`,
              only: ["whatsapp", "sms"],
            });
            if (!sent.sent) {
              return { ok: false, setupPath, message: `We could not send it: ${sent.reason} Copy the link and pass it on yourself.` };
            }
            return {
              ok: true, setupPath, channel: sent.channel, to: sent.to, test: sent.test,
              message: sent.test
                ? `Test mode: nothing was sent. The message is in /admin → Messages.`
                : `Sent to ${sent.to} by ${sent.channel === "whatsapp" ? "WhatsApp" : "SMS"}. The link works once, for seven days.`,
            };
          }
          case "ai-access": {
            const on = b.on === true;
            await store.run("UPDATE users SET ai_app_access = ? WHERE id = ?", [on ? 1 : 0, id]);
            if (!on) await store.run("UPDATE api_keys SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL", [Date.now(), id]);
            return { ok: true, message: on ? `${person.name} may connect an outside assistant.` : `${person.name} may no longer connect an outside assistant.` };
          }
          case "link-employee": {
            const code = u.str(b.employeeCode);
            if (code) await checkEmployee(req, code, id);
            await store.run("UPDATE users SET employee_code = ? WHERE id = ?", [code, id]).catch(employeeTaken);
            return { ok: true, message: code ? `${person.name} is now linked to employee ${code}.` : `${person.name} is no longer linked to an employee.` };
          }
          case undefined:
            break;
          default:
            bad("We do not know that action.");
        }

        /* Who they are: name, username, phone number, email address. Only
           what was sent changes; an empty phone or email takes it away. */
        const identity: Array<[string, string | null]> = [];
        if (b.name !== undefined) {
          const name = V.optStr(b.name, "The name", { max: 120 });
          if (!name) bad("Enter the person's name.");
          identity.push(["name", name]);
        }
        let username: string | null = null, phone: string | null | undefined, email: string | null | undefined;
        if (b.username !== undefined) {
          const typed = typeof b.username === "string" ? b.username.trim().toLowerCase() : "";
          /* A username made before the rules (two letters, from an email
             address) may be kept as it is; a new one follows them. */
          username = typed && typed === (person.username ?? "").toLowerCase() ? typed : normalizeUsername(b.username);
          identity.push(["username", username]);
        }
        if (b.phone !== undefined) { phone = normalizePhone(b.phone); identity.push(["phone", phone]); }
        if (b.email !== undefined) { email = normalizeEmail(b.email); identity.push(["email", email]); }
        /* Checked now, written after the role and scope are checked, so a
           refused role does not leave a half-saved change behind. */
        if (identity.length) await assertIdentityFree(store, { username, phone, email }, id);

        if (b.role !== undefined) {
          const role = u.str(b.role);
          const def = role ? roles.get(role) : undefined;
          if (!role || !def) bad("We do not know that role.");
          const theirs = new Set(req.user.permissions);
          const tooMuch = def.permissions.filter((p) => !theirs.has(p));
          if (tooMuch.length) bad(`You cannot give someone access you do not have yourself: ${tooMuch.map((p) => PERMISSION_LABELS[p] ?? p).join(", ")}.`, 403);
          await store.run("UPDATE users SET role = ? WHERE id = ?", [role, id]);
        }
        if (b.scope !== undefined) {
          const rows = cleanScope(b.scope);
          if (rows.length === 0 && mine.locations !== null) {
            bad("You cannot give somebody everything: your own access is limited. Choose the companies or places they may see.", 403);
          }
          await checkScopeWithin(rows, mine);
          await store.tx(async (t) => {
            await t.run("DELETE FROM user_scope WHERE user_id = ?", [id]);
            for (const row of rows) {
              await t.run("INSERT INTO user_scope (user_id, kind, value) VALUES (?, ?, ?)", [id, row.kind, row.value]);
            }
          });
          /* Narrowing someone's access takes effect now, not at their next sign-in. */
          await store.run("DELETE FROM sessions WHERE user_id = ?", [id]);
        }
        if (identity.length) {
          const sets = identity.map(([col]) => `${col} = ?`);
          const params: Array<string | number | null> = identity.map(([, v]) => v);
          /* A new phone number is not confirmed yet. */
          if (phone !== undefined && phone !== person.phone) sets.push("phone_verified_at = NULL");
          try {
            await store.run(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`, [...params, id]);
          } catch (e) {
            const conflict = identityConflict(e);
            if (conflict) throw conflict;
            throw e;
          }
        }
        return { ok: true, message: `${person.name} has been updated.` };
      },

      "PUT rbac/roles": async (req) => {
        u.need(req, "users.manage");
        const b = (req.body ?? {}) as { key?: string; label?: string; permissions?: string[] };
        const key = u.str(b.key)?.toLowerCase() ?? null;
        if (!key) bad("Choose a role first.");
        if (!/^[a-z][a-z0-9_.-]{1,30}$/.test(key)) bad("A role's key is a short word: letters, numbers, dots and dashes.");
        if (key === req.user.role) bad("You cannot change your own role. Ask another administrator.", 403);
        const perms = [...new Set(V.list<unknown>(b.permissions, "Permissions", { max: 500 })
          .filter((p): p is string => typeof p === "string" && (PERMISSIONS as readonly string[]).includes(p)))];
        const label = V.optStr(b.label, "The role's name", { max: 80 });
        const theirs = new Set(req.user.permissions);
        const tooMuch = perms.filter((p) => !theirs.has(p));
        if (tooMuch.length) bad("You cannot give a role access you do not have yourself.", 403);

        const existing = await store.one<{ permissions: string; built_in: number; label: string }>(
          "SELECT permissions, built_in, label FROM roles WHERE key = ?", [key],
        );
        const before = new Set((existing?.permissions ?? "").split(",").filter(Boolean));
        /* A role holding access you lack is not yours to change, even to take away from. */
        const above = [...before].filter((p) => !theirs.has(p));
        if (above.length) bad("That role holds access you do not have, so you cannot change it.", 403);
        const after = new Set(perms);
        const gives = [...after].filter((p) => !before.has(p));
        const takes = [...before].filter((p) => !after.has(p));

        /* A role is shared by everyone who holds it. An administrator limited
           to some companies or stores may change it only when every active
           holder sits inside their own reach, the same test as editing one
           person; otherwise they would change access for people they cannot
           manage one by one. */
        const mine = await actorReach(req);
        if (existing && mine.locations !== null) {
          const holders = await store.query<{ id: number }>(
            "SELECT id FROM users WHERE active = 1 AND role = ?", [key]);
          for (const h of holders) {
            const reach = await reachOf(await store.query<{ kind: string; value: string }>(
              "SELECT kind, value FROM user_scope WHERE user_id = ?", [h.id]));
            if (!within(reach, mine)) bad("People outside your own access hold this role, so you cannot change it.", 403);
          }
        }

        /* Somebody must always be able to manage access. */
        if (takes.includes("users.manage")) {
          const others = await store.query<{ n: number }>(
            `SELECT COUNT(*) AS n FROM users WHERE active = 1 AND role <> ? AND role IN (
               SELECT key FROM roles WHERE ',' || permissions || ',' LIKE '%,users.manage,%')`, [key]);
          if (Number(others[0]?.n ?? 0) === 0) bad("Nobody else would be able to manage access. Keep this permission on the role.", 409);
        }

        await store.run(
          `INSERT INTO roles (key, label, built_in, permissions) VALUES (?, ?, 0, ?)
           ON CONFLICT (key) DO UPDATE SET label = excluded.label, permissions = excluded.permissions`,
          [key, label ?? existing?.label ?? key, perms.join(",")],
        );
        /* Sessions read the role at each request, so the change is live at once. */
        return {
          ok: true,
          gives: gives.map((p) => PERMISSION_LABELS[p] ?? p),
          takes: takes.map((p) => PERMISSION_LABELS[p] ?? p),
          message: `Saved. ${gives.length} added, ${takes.length} removed.`,
        };
      },
    },

    idem: ["POST rbac/people", "PUT rbac/roles"],

    api: {
      /** Other modules ask here rather than re-reading the scope themselves. */
      async locationCodes(req: Req) {
        const s = await u.locationScope(req);
        return s.codes;
      },
    },
  };
};
