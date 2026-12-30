/**
 * The database's life: the first owner of an empty one, and clearing the
 * business data out of a used one.
 *
 *   GET  lifecycle/setup   is setup open?                      (no sign-in)
 *   POST lifecycle/setup   make the first owner                (no sign-in)
 *   GET  lifecycle/wipe    what a clear would take away        (platform.admin)
 *   POST lifecycle/wipe    clear all business data             (platform.admin)
 *
 * Setup needs no sign-in, because on an empty database nobody can sign in.
 * That makes it the most dangerous door in the product, so it opens only
 * while there is no active user at all, only with the PF_SETUP_TOKEN the
 * operator set on the server, and only once: after it has made an owner it
 * stays shut, even if every account is later switched off.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { giveMailbox } from "../mailbox.ts";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Ctx, ModuleDef, Req } from "../types.ts";
import { audit } from "../audit.ts";
import { hashPassword, verifyPassword } from "../session.ts";
import { assertIdentityFree, normalizeEmail, normalizePhone, normalizeUsername } from "../identity.ts";
import { unclassifiedTables, wipeBusinessData, wipePreview } from "../wipe.ts";

/** The phrase typed to confirm a clear. Exact, capitals included. */
export const WIPE_PHRASE = "CLEAR ALL BUSINESS DATA";

/** Set once setup has made an owner; setup never opens again after it. */
const SETUP_FLAG = "_setup.done";

/* A cheap brake on guessing the token, kept in the database rather than in
   memory, because a serverless host has many short-lived processes. */
const SETUP_TRIES = 10;
const SETUP_WINDOW_MS = 15 * 60_000;

const here = dirname(fileURLToPath(import.meta.url));

/** Compared as hashes, so neither the time taken nor the lengths say
 *  anything about how close a guess was. */
function sameSecret(given: string, expected: string): boolean {
  const a = createHash("sha256").update(given, "utf8").digest();
  const b = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(a, b);
}

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  const setupToken = () => (process.env.PF_SETUP_TOKEN ?? "").trim();
  const hasActiveUser = async () =>
    Boolean(await store.one("SELECT id FROM users WHERE active = 1 LIMIT 1"));
  const setupDone = async () =>
    Boolean(await store.one("SELECT key FROM settings WHERE key = ?", [SETUP_FLAG]));

  async function setupState() {
    const active = await hasActiveUser();
    const done = await setupDone();
    if (active || done) {
      return { open: false, needed: false, reason: "done" as const,
        message: "This site is already set up. Sign in, or ask an administrator for an account." };
    }
    if (!setupToken()) {
      return { open: false, needed: true, reason: "no-token" as const,
        message: "Setup is closed. Whoever runs the server sets PF_SETUP_TOKEN to a long random value, then opens this page again." };
    }
    return { open: true, needed: true, reason: null,
      message: "Nobody has an account yet. Make the first sign-in." };
  }

  const ipOf = (req: Req) => req.headers?.["x-forwarded-for"]?.split(",")[0]?.trim()
    ?? req.headers?.["x-real-ip"] ?? null;

  return {
    action: "lifecycle",
    routes: {
      "GET lifecycle/setup": async () => {
        const s = await setupState();
        return { open: s.open, needed: s.needed, reason: s.reason, message: s.message };
      },

      "POST lifecycle/setup": async (req) => {
        const b = (req.body ?? {}) as Record<string, unknown>;
        const state = await setupState();
        if (!state.open) bad(state.message, state.reason === "done" ? 409 : 403);

        const since = Date.now() - SETUP_WINDOW_MS;
        const tries = await store.one<{ n: number }>(
          "SELECT COUNT(*) AS n FROM audit WHERE action = 'lifecycle.setup' AND outcome = 'refused' AND at > ?", [since]);
        if (Number(tries?.n ?? 0) >= SETUP_TRIES) {
          bad("Too many wrong setup tokens. Wait a quarter of an hour, then try again.", 429);
        }

        const token = typeof b.token === "string" ? b.token.trim() : "";
        if (!token) bad("Enter the setup token from the server's settings.");
        if (!sameSecret(token, setupToken())) bad("That setup token is not right.", 403);

        /* Who is setting up: whoever holds the server's setup token. Usually
           that is whoever runs the platform, who needs /admin and then invites
           the owner; a business owner setting up their own site is the owner. */
        const role = b.role === undefined ? "owner" : b.role;
        if (role !== "developer" && role !== "owner") bad("Choose who you are: the platform's administrator, or the owner.");
        const name = u.str(b.name);
        const password = typeof b.password === "string" ? b.password : "";
        if (!name) bad("Enter your name.");
        if (name.length > 80) bad("A name can be 80 characters at most.");
        const username = normalizeUsername(b.username);
        const phone = normalizePhone(b.phone);
        const email = normalizeEmail(b.email);
        const minLength = Math.max(10, Number(await store.setting("security.passwordLength", "10")) || 10);
        if (password.length < minLength) bad(`A password needs at least ${minLength} characters.`);
        if (password.length > 200) bad("A password can be 200 characters at most.");

        const { hash, salt } = hashPassword(password);
        const at = Date.now();
        await store.tx(async (t) => {
          /* The claim comes first and only one request can win it, so two
             people opening setup at the same moment cannot both become owner. */
          const claim = await t.run(
            "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO NOTHING",
            [SETUP_FLAG, username, at]);
          if (claim.changes !== 1) bad("This site is already set up. Sign in instead.", 409);
          if (await t.one("SELECT id FROM users WHERE active = 1 LIMIT 1")) {
            bad("This site is already set up. Sign in instead.", 409);
          }
          /* Only a switched-off sign-in can still hold one of these. */
          await assertIdentityFree(t, { username, phone, email });
          /* The whole group: no user_scope rows means no limit. */
          await t.run(
            `INSERT INTO users (email, username, phone, name, role, password_hash, password_salt, active, two_factor_enabled,
                                failed_attempts, ai_app_access, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, 0, 0, ?)`,
            [email, username, phone, name, role, hash, salt, at]);
        });
        const first = await store.one<{ id: number }>("SELECT id FROM users WHERE username = ? AND active = 1", [username]);
        if (first) await giveMailbox(store, Number(first.id));
        return {
          ok: true, username, email, phone, role,
          message: role === "developer"
            ? `You are the platform's administrator. Sign in as ${username}, then add the owner's sign-in from /admin → Sign-ins.`
            : `You are the owner. Sign in as ${username} with that password.`,
        };
      },

      "GET lifecycle/wipe": async (req) => {
        u.need(req, "platform.admin");
        const preview = await wipePreview(store);
        const others = await store.one<{ n: number }>(
          "SELECT COUNT(*) AS n FROM users WHERE id <> ?", [req.user.id]);
        return { ...preview, otherLogins: Number(others?.n ?? 0), phrase: WIPE_PHRASE };
      },

      "POST lifecycle/wipe": async (req) => {
        u.need(req, "platform.admin");
        /* A clear empties the whole group, so it is for somebody who sees the
           whole group, signed in themselves: not an assistant or a script
           holding their key. */
        if (req.user.via) bad("Clear business data from the app, signed in yourself.", 403);
        const s = req.user.scope;
        if ([s.companies, s.regions, s.locations, s.customers].some((v) => v !== null && v.length > 0)) {
          bad("Only somebody who sees the whole group can clear its data.", 403);
        }

        const b = (req.body ?? {}) as Record<string, unknown>;
        if (b.confirm !== WIPE_PHRASE) bad(`Type ${WIPE_PHRASE} exactly, in capitals, to confirm.`);
        if (typeof b.password !== "string" || b.password === "") bad("Enter your password.");
        if (b.removeOtherLogins !== undefined && typeof b.removeOtherLogins !== "boolean") {
          bad("Say whether the other sign-ins should go as well.");
        }
        const removeOtherLogins = b.removeOtherLogins === true;

        const me = await store.one<{ password_hash: string | null; password_salt: string | null }>(
          "SELECT password_hash, password_salt FROM users WHERE id = ? AND active = 1", [req.user.id]);
        if (!me?.password_hash || !me.password_salt || !verifyPassword(b.password, me.password_hash, me.password_salt)) {
          bad("That password is not right.", 403);
        }

        /* A table this release added and nobody classified would be kept or
           cleared by accident. Refuse rather than guess; the guard test
           should have caught it before it shipped. */
        const schema = await readFile(join(here, "..", "schema.sql"), "utf8");
        const loose = unclassifiedTables(schema);
        if (loose.length) {
          bad(`Nothing was cleared: ${loose.join(", ")} ${loose.length === 1 ? "is" : "are"} not classified in server/wipe.ts.`, 409);
        }

        /* On the record before anything happens, so a clear that fails or is
           rolled back still leaves a trace. */
        await audit(ctx, req, { action: "lifecycle.wipe.requested", detail: { removeOtherLogins } });

        const out = await wipeBusinessData(store, {
          keepUserIds: [req.user.id],
          removeOtherLogins,
          actor: { id: req.user.id, name: req.user.name, role: req.user.role, ip: ipOf(req) },
        });
        store.invalidateSettings();
        return { cleared: out.cleared, totalRows: out.totalRows, at: out.at,
          removedLogins: out.removedLogins, switchedOff: out.switchedOff };
      },
    },

    idem: ["POST lifecycle/setup", "POST lifecycle/wipe"],
  };
};
