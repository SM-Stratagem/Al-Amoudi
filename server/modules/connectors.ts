/** §11 The adapter pattern. Capabilities read "Not known yet" until the
 *  vendor confirms them. A connector that is not configured is never called. */
import type { Ctx, ModuleDef } from "../types.ts";

export type DataKind =
  | "customers" | "contacts" | "activities" | "credit"
  | "parts" | "fitment" | "stock" | "sales" | "invoices"
  | "purchase_orders" | "receipts" | "returns" | "warranty" | "cores" | "prices";

export interface Capability {
  kind: DataKind; direction: "in" | "out";
  history?: string; granularity?: string; confirmed: boolean;
}

const UNCONFIRMED = "Not known yet — vendor API documentation not received";

const WISDOM_KINDS: DataKind[] = ["customers", "contacts", "activities", "credit", "sales"];
const ERP_KINDS: DataKind[] = ["parts", "stock", "sales", "invoices", "purchase_orders", "receipts", "returns", "prices"];

/** The fields PartsControl needs per kind. This is the contract we hand the vendor. */
export const CONTRACT: Record<string, Array<{ field: string; type: string; required: boolean; note: string }>> = {
  customers: [
    { field: "code", type: "text", required: true, note: "A stable identifier that never changes." },
    { field: "name", type: "text", required: true, note: "" },
    { field: "type", type: "text", required: false, note: "workshop, garage, fleet, dealer or retail chain." },
    { field: "region", type: "text", required: false, note: "" },
    { field: "creditLimit", type: "money", required: false, note: "Null where no limit is set — never zero." },
    { field: "creditUsed", type: "money", required: false, note: "" },
    { field: "terms", type: "text", required: false, note: "" },
  ],
  stock: [
    { field: "partCode", type: "text", required: true, note: "Matched against our part number or barcode." },
    { field: "locationCode", type: "text", required: true, note: "" },
    { field: "onHand", type: "number", required: true, note: "Signed. A negative balance is kept and flagged." },
    { field: "onOrder", type: "number", required: false, note: "" },
    { field: "snapshotAt", type: "timestamp", required: true, note: "With an explicit timezone." },
  ],
  sales: [
    { field: "documentId", type: "text", required: true, note: "With lineId, this is what makes a re-pull idempotent." },
    { field: "lineId", type: "text", required: true, note: "" },
    { field: "date", type: "date", required: true, note: "In the source's own timezone, stated." },
    { field: "partCode", type: "text", required: true, note: "" },
    { field: "locationCode", type: "text", required: true, note: "" },
    { field: "customerCode", type: "text", required: false, note: "" },
    { field: "qty", type: "number", required: true, note: "Signed. Returns are negative." },
    { field: "netValue", type: "money", required: false, note: "Excluding tax. Null where the source does not send it." },
    { field: "cost", type: "money", required: false, note: "Only where we are authorised to receive it." },
  ],
  parts: [
    { field: "partCode", type: "text", required: true, note: "" },
    { field: "name", type: "text", required: true, note: "" },
    { field: "group", type: "text", required: false, note: "" },
    { field: "barcode", type: "text", required: false, note: "" },
    { field: "supersededBy", type: "text", required: false, note: "The chain is a first-class feature here." },
    { field: "listPrice", type: "money", required: false, note: "" },
    { field: "coreCharge", type: "money", required: false, note: "On rebuilt parts." },
  ],
  fitment: [
    { field: "partCode", type: "text", required: true, note: "" },
    { field: "make", type: "text", required: true, note: "" },
    { field: "model", type: "text", required: true, note: "" },
    { field: "yearFrom", type: "number", required: false, note: "" },
    { field: "yearTo", type: "number", required: false, note: "" },
    { field: "engineCode", type: "text", required: false, note: "" },
  ],
};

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

  const capabilitiesFor = (key: string): Capability[] => {
    const kinds = key === "wisdom-crm" ? WISDOM_KINDS : key === "erp" ? ERP_KINDS : [];
    return kinds.map((kind) => ({ kind, direction: "in", confirmed: false }));
  };

  return {
    action: "connectors",
    routes: {
      "GET connectors/list": async (req) => {
        u.needAny(req, ["settings.manage", "data.manage"]);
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
        const key = u.str(q.key);
        if (!key) bad("Choose a connector first.");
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
          guards: [
            "A pull is staged, reconciled against the live figures, then published with a rollback target. Nothing is written straight into live data.",
            `A publish is refused when the staged totals differ from the live totals by more than ${await store.setting("general.syncRemoveWarnPct", "20")}%.`,
            "A sync that would remove more than a fifth of the rows is held for a person to look at.",
          ],
        };
      },

      "PUT connectors/mapping": async (req) => {
        u.need(req, "settings.manage");
        const b = (req.body ?? {}) as { connector?: string; kind?: string; ourField?: string; theirField?: string };
        const connector = u.str(b.connector), kind = u.str(b.kind), ourField = u.str(b.ourField);
        if (!connector || !kind || !ourField) bad("Choose the connector, the kind of data and our field.");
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
        if (b.writeEnabled) {
          if (!u.str(b.writeReference)) {
            bad("Writing back to a source system needs a reference: who approved it and when. It is kept with the setting.", 400);
          }
        }
        const sets: string[] = [];
        const params: Array<string | number | null> = [];
        if (b.enabled !== undefined) { sets.push("enabled = ?"); params.push(b.enabled ? 1 : 0); }
        if (b.writeEnabled !== undefined) { sets.push("write_enabled = ?"); params.push(b.writeEnabled ? 1 : 0); }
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
