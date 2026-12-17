# Screen and data readiness

The seeded dashboards, numbers, calculations and actions are synthetic. No real Wisdom records are connected. Sign-in is real (scrypt passwords, lockout, optional TOTP 2FA, per-company scope, audit log), but a demo deploy may share one password between seeded people, so do not upload real customer, HR, inventory, financial or transactional data until the security review in the implementation order below is done.

| Screen | Data needed | Additional work before real use |
|---|---|---|
| Owner, finance, sales, trends and branch comparison | Companies, branches, invoices and credit note lines, taxes, discounts, costs and budgets | Agree revenue/profit definitions, credit-note treatment, cutoffs, currency, permissions and reconciliation. |
| Stock, products, prices and location map | Product master, aliases/OEM numbers, warehouse/branch directory, stock snapshots, price lists | Confirm units, warehouse permissions, reservations and source freshness. Map product aliases and pricing validity. |
| Replenishment, reorder, priority and ageing | Stock/movements, sales history, lead times, reorder settings, transfers and inventory ageing | Validate formulas with operations. Missing inputs must show unavailable, not synthetic values. Recommendations need explainable evidence and human review. |
| Shipments, suppliers and supply chain | Purchase orders and lines, supplier directory, receipts and ETAs | Define open/late quantities, partial receipts, dates and status mapping. |
| Customers, missed opportunities and returns | Customer master, invoice/credit lines, quotes and lost-sale reasons | Confirm quote/lost-sales capture, permissions and return/reversal treatment. |
| Employee tracking and tasks | Employee master, approved attendance source, sales-to-employee attribution, tasks | Attendance may come from another system; agree lawful access, restrictions and identity matching. Demo tasks are app events, not ERP writes. |
| Data centre, quality, status and audit | Integration runs, schema validation, rejected rows, reconciliation, sync timestamps, user access | Build ingestion persistence, run state, retries, alerts, audit, retention and protected admin. Current admin only logs selected HTTP activity. |
| MCP and business assistant | Authorised, scoped canonical data and verified tool contracts | Replace demo identity requirement with robust per-user/tenant authorization; enforce data scope; no real data before security review. |

## Connection and import foundation

`integration/validate.mjs` checks an offline UTF-8 CSV against configurable source-column mappings for candidate branch, product, stock and sales datasets. It validates required fields, duplicate row keys, selected dates/decimals and structural issues without writing data to the ERP or uploading data. Examples are synthetic. It does not load the app database, reconcile with the ERP, parse XLSX, schedule runs, perform cross-file joins or prove completeness. Canonical fields and keys are provisional until the actual vendor and exports are confirmed.

```
npm run validate-import -- stock examples/stock.csv examples/stock-mapping.json
```

Exit codes: 0 = no format errors; 2 = rows rejected; 1 = configuration, file or parser error. Report contains row numbers and error types, not row contents. Copy the example mapping and replace source header names to match your export. Required column names are defined in `integration/validate.mjs`. Convert XLSX to UTF-8 CSV with dates and identifiers preserved. Avoid changing identifiers with spreadsheet number formatting. `quantity` is currently a provisional signed decimal and `snapshot_at` requires an explicit timezone (ISO 8601).

## Implementation order

1. Verify product/version, source reports, availability and permissible access with Wisdom/Al Amoudi; obtain redacted samples and define mapping, scope, cutoffs and contracts.
2. Implement a dedicated protected environment with real authentication, tenant and branch-scoped authorization, protected admin and MCP, secrets, backups, retention and no public demo access to real data.
3. Add encrypted staging, persistent immutable batch metadata, row-level quarantine, cross-entity validation, snapshot handling, idempotent replay and reconciliation; promote complete validated snapshots atomically. Build a protected upload/import review workflow.
4. Implement exactly one vendor-approved read-only adapter: API, scheduled structured files, or private-network reporting views. Record source watermarks and late changes; never write to the ERP. Add scheduling, retries, backfill, alerts and run-level observability.
5. Replace each synthetic page with authorised canonical read models, source/freshness badges and unavailable/empty states. Validate metrics, filters and exports with operational owners, then pilot one branch.

Integration remains read-only: operational recommendations and approval UIs must not claim that ERP updates occurred. Write-back, if requested later, requires a separate scoped project and explicit authorization.
