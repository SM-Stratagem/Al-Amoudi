/** §11 The adapter pattern. Capabilities read "Not known yet" until the
 *  vendor confirms them. A connector that is not configured is never called. */
import type { Ctx, ModuleDef } from "../types.ts";

import { CONNECTOR, INGEST_CONTRACT, KINDS, ensureWisdomConnector } from "../ingest.ts";

export type DataKind = (typeof KINDS)[number];

export interface Capability {
  kind: DataKind; direction: "in" | "out";
  history?: string; granularity?: string; confirmed: boolean;
}

const UNCONFIRMED = "Not known yet — Versatile's data dictionary not received";

/** The fields we take per kind: the contract the Wisdom reader is built to.
 *  One definition, in server/ingest.ts, so what this page shows and what a
 *  batch is checked against can never disagree. */
export const CONTRACT: Record<string, Array<{ field: string; type: string; required: boolean; note: string }>> =
  Object.fromEntries(KINDS.map((k) => [k, INGEST_CONTRACT[k].fields.map((f) => ({
    field: f.field, type: f.type === "enum" ? `one of: ${f.values!.join(", ")}` : f.type, required: f.required, note: f.note,
  }))]));

export const VENDOR_QUESTIONS = [
  "Exact product, vendor, version and build; licensed modules; cloud or on-premise; and a technical contact.",
  "Supported integration methods for that version: an API with documentation and a sandbox, scheduled CSV or XLSX exports, SFTP, or approved read-only reporting views?",
  "For each dataset: the documented schema, table or report names, stable identifiers, sample exports, volumes, timezone and date formats.",
  "How do we read only what has changed? Is there a revision cursor, and how are late edits, voids and deletions represented?",
  "How are VAT, discounts, landed cost, units, currency and branch transfers represented, and which report is authoritative for reconciliation?",
  "Can we have a dedicated read-only service account, private connectivity, and permission to use redacted sample data in a test environment?",
  "If write-back is ever needed, what is the vendor-supported path, and what approvals does it need?",
];

export default (ctx: Ctx): ModuleDef => {
  const { store, u } = ctx;
  /* an explicit annotation, so TypeScript narrows on its `never` return */
  const bad: (msg: string, status?: number) => never = ctx.bad;

  /* Wisdom is the ERP (and has no CRM module): one connector, keyed
     "wisdom", taking every kind the ingest pipeline publishes. What its
     database actually holds for each stays unconfirmed until Versatile
     sends the data dictionary. */
  const capabilitiesFor = (key: string): Capability[] =>
    key === CONNECTOR ? KINDS.map((kind) => ({ kind, direction: "in" as const, confirmed: false })) : [];

  return {
    action: "connectors",
    routes: {
      "GET connectors/list": async (req) => {
        u.needAny(req, ["settings.manage", "data.manage"]);
        await ensureWisdomConnector(store);
        const rows = await store.query<Record<string, unknown>>(
          "SELECT key, label, enabled, status, last_run_at, last_reason, write_enabled FROM connectors");
        return {
          rows: rows.map((r) => ({
            key: r.key, label: r.label,
            enabled: Number(r.enabled) === 1,
            status: r.status, lastRunAt: r.last_run_at,
            lastReason: r.last_reason ?? (r.status === "unconfigured" ? UNCONFIRMED : null),
            writeEnabled: Number(r.write_enabled) === 1,
            readOnly: Number(r.write_enabled) !== 1,
            capabilities: capabilitiesFor(String(r.key)),
          })),
          total: rows.length,
          note: "Every connector is read-only by default. Nothing is written to a source system unless its capabilities say it can and an owner switches it on with a reference.",
        };
      },

      "GET connectors/one": async (req, _res, q) => {
        u.needAny(req, ["settings.manage", "data.manage"]);
        const asked = u.str(q.key);
        if (!asked) bad("Choose a connector first.");
        await ensureWisdomConnector(store);
        /* An old link to the "erp" or "wisdom-crm" page lands on Wisdom. */
        const key = asked === "erp" || asked === "wisdom-crm" ? CONNECTOR : asked;
        const c = await store.one<Record<string, unknown>>("SELECT * FROM connectors WHERE key = ?", [key]);
        if (!c) bad("We could not find that connector.", 404);
        const mappings = await store.query<Record<string, unknown>>(
          "SELECT id, kind, our_field, their_field, confirmed FROM connector_mappings WHERE connector = ? ORDER BY kind, our_field", [key]);
        const runs = await store.query<Record<string, unknown>>(
          "SELECT id, kind, started_at, finished_at, rows_in, rows_rejected, outcome, reason FROM connector_runs WHERE connector = ? ORDER BY started_at DESC LIMIT 20", [key]);

        return {
          connector: {
            key: c.key, label: c.label, enabled: Number(c.enabled) === 1,
            status: c.status, lastRunAt: c.last_run_at,
            lastReason: c.last_reason ?? (c.status === "unconfigured" ? UNCONFIRMED : null),
            writeEnabled: Number(c.write_enabled) === 1,
            hasSecret: Boolean(c.secret_cipher),
          },
          capabilities: capabilitiesFor(key).map((cap) => ({
            ...cap,
            historyLabel: cap.confirmed ? cap.history : UNCONFIRMED,
            granularityLabel: cap.confirmed ? cap.granularity : UNCONFIRMED,
          })),
          contract: Object.fromEntries(
            capabilitiesFor(key).map((cap) => [cap.kind, CONTRACT[cap.kind] ?? []]),
          ),
          mappings: mappings.map((m) => ({
            id: m.id, kind: m.kind, ourField: m.our_field, theirField: m.their_field,
            confirmed: Number(m.confirmed) === 1,
          })),
          runs,
          vendorQuestions: VENDOR_QUESTIONS,
          /* What the code does, not what it hopes to. */
          guards: [
            "Every batch is staged row by row, checked against the contract, and published in one transaction. A batch that fails half way writes nothing.",
            "A row that fails a check — an unknown store, an unknown item, a missing field — waits in quarantine with the reason, and is never guessed at.",
            "Re-sending a batch, or the same rows in a new one, changes nothing: rows are keyed on Wisdom's own company, document and line.",
            "Nothing is ever written back to Wisdom. The reader's key can send batches and do nothing else.",
          ],
        };
      },

      "PUT connectors/mapping": async (req) => {
        u.need(req, "settings.manage");
        const b = (req.body ?? {}) as { connector?: string; kind?: string; ourField?: string; theirField?: string };
        const connector = u.str(b.connector), kind = u.str(b.kind), ourField = u.str(b.ourField);
        if (!connector || !kind || !ourField) bad("Choose the connector, the kind of data and our field.");
        if (connector.length > 40 || kind.length > 40 || ourField.length > 80 || (u.str(b.theirField) ?? "").length > 120) {
          bad("That mapping is too long to be a field name.");
        }
        const known = await store.one<{ key: string }>("SELECT key FROM connectors WHERE key = ?", [connector]);
        if (!known) bad("We could not find that connector.", 404);
        const existing = await store.one<{ id: number }>(
          "SELECT id FROM connector_mappings WHERE connector = ? AND kind = ? AND our_field = ?",
          [connector, kind, ourField]);
        if (existing) {
          await store.run("UPDATE connector_mappings SET their_field = ?, confirmed = ? WHERE id = ?",
            [u.str(b.theirField), b.theirField ? 1 : 0, existing.id]);
        } else {
          await store.run(
            "INSERT INTO connector_mappings (connector, kind, our_field, their_field, confirmed) VALUES (?, ?, ?, ?, ?)",
            [connector, kind, ourField, u.str(b.theirField), b.theirField ? 1 : 0]);
        }
        return { ok: true, message: "Mapping saved." };
      },

      "PUT connectors/one": async (req) => {
        u.need(req, "settings.manage");
        const b = (req.body ?? {}) as { key?: string; enabled?: boolean; secret?: string; writeEnabled?: boolean; writeReference?: string };
        const key = u.str(b.key);
        if (!key) bad("Choose a connector first.");
        if (key.length > 64) bad("That is not a connector.");
        for (const [name, v] of [["enabled", b.enabled], ["writeEnabled", b.writeEnabled]] as const) {
          if (v !== undefined && typeof v !== "boolean") bad(`${name} must be on or off.`);
        }
        if (b.writeReference !== undefined && (typeof b.writeReference !== "string" || b.writeReference.length > 500)) {
          bad("The reference must be text, up to 500 characters.");
        }
        /* An unknown key would update nothing and still say "Saved". */
        if (!(await store.one("SELECT key FROM connectors WHERE key = ?", [key]))) bad("There is no connector by that name.", 404);
        if (b.writeEnabled) {
          if (!u.str(b.writeReference)) {
            bad("Writing back to a source system needs a reference: who approved it and when. It is kept with the setting.", 400);
          }
        }
        const sets: string[] = [];
        const params: Array<string | number | null> = [];
        if (b.enabled !== undefined) { sets.push("enabled = ?"); params.push(b.enabled ? 1 : 0); }
        if (b.writeEnabled !== undefined) { sets.push("write_enabled = ?"); params.push(b.writeEnabled ? 1 : 0); }
        if (b.secret !== undefined && b.secret !== null && typeof b.secret !== "string") bad("The secret must be text.");
        if (typeof b.secret === "string" && b.secret.length > 4000) bad("That secret is too long.");
        if (b.secret !== undefined) {
          const { encrypt } = await import("../crypto.ts");
          sets.push("secret_cipher = ?");
          params.push(b.secret ? encrypt(b.secret) : null);
          sets.push("status = ?");
          params.push(b.secret ? "disconnected" : "unconfigured");
        }
        if (sets.length === 0) bad("Nothing to change.");
        params.push(key);
        await store.run(`UPDATE connectors SET ${sets.join(", ")} WHERE key = ?`, params);
        return { ok: true, message: "Saved. The connector is not called until it is both set up and switched on." };
      },
    },

    api: { capabilitiesFor, CONTRACT, VENDOR_QUESTIONS },
  };
};
