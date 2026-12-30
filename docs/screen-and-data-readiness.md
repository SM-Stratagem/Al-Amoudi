# Screen and data readiness

A new database starts empty: every screen shows only what has been loaded, and says so when it has nothing. Data arrives by upload in the Data Centre, or by Wisdom batches once the reader runs (nothing is connected to Wisdom yet; see [WISDOM-CONNECT.md](WISDOM-CONNECT.md)). Sign-in is real: usernames or phone numbers, scrypt passwords, lockout, one-time codes, optional two-step, per-company and per-store limits, an audit log. Before real data goes in, make the owner at `/setup`, remove `PF_DEMO_PASSWORD` and set `PF_SECRET_KEY` (the go-live list in [CHANGELOG.md](../CHANGELOG.md)).

| Screen | Data needed | Additional work before real use |
|---|---|---|
| Owner, finance, sales, trends and branch comparison | Companies, branches, invoices and credit note lines, taxes, discounts, costs and budgets | Agree revenue/profit definitions, credit-note treatment, cutoffs, currency, permissions and reconciliation. |
| Stock, products, prices and location map | Product master, aliases/OEM numbers, warehouse/branch directory, stock snapshots, price lists | Confirm units, warehouse permissions, reservations and source freshness. Map product aliases and pricing validity. |
| Replenishment, reorder, priority and ageing | Stock/movements, sales history, lead times, reorder settings, transfers and inventory ageing | Validate formulas with operations. Missing inputs must show unavailable, not synthetic values. Recommendations need explainable evidence and human review. |
| Shipments, suppliers and supply chain | Purchase orders and lines, supplier directory, receipts and ETAs | Define open/late quantities, partial receipts, dates and status mapping. |
| Customers, missed opportunities and returns | Customer master, invoice/credit lines, quotes and lost-sale reasons | Confirm quote/lost-sales capture, permissions and return/reversal treatment. |
| Employee tracking and tasks | Employee master, approved attendance source, sales-to-employee attribution, tasks | Attendance may come from another system; agree lawful access, restrictions and identity matching. Tasks are app events, not ERP writes. |
| Data centre, quality, status and audit | Integration runs, schema validation, rejected rows, reconciliation, sync timestamps, user access | Built: staging, quarantine with reasons, idempotent batches, undo for files, freshness, run history, health alerts and a protected /admin. Left: reconciling against a signed ERP report once real data is in. |
| MCP and business assistant | Authorised, scoped canonical data and verified tool contracts | Built: per-person API keys that carry their owner's permissions and company limits, read-only by default and rate-limited. Left: an AI key on the live site if the assistant should answer there. |

## Loading data

Two ways in, one pipeline: **Data Centre → Upload a file** (Excel or CSV,
mapped column by column, with every rejected row and its reason shown) and
**Wisdom batches** to `POST /api/data/ingest/batch`. Both stage every row,
publish idempotently (the same file or batch twice changes nothing), and
hold what cannot be placed in quarantine with a reason. Al Amoudi's own
exports load the same way, uploaded in the Data Centre. Nothing ever writes back to the
ERP.

## Implementation order

1. **Open:** confirm the Wisdom version, source reports and permitted access with Versatile and Al Amoudi IT; get redacted samples and agree mapping, scope and cutoffs.
2. **Done:** a protected environment with real sign-in, company- and store-scoped access, a protected /admin and agent endpoint, encrypted secrets, backups and retention.
3. **Done:** staging, batch records, row-level quarantine, idempotent replay and undo for files, behind an upload review in the Data Centre.
4. **Open:** the one read-only reader inside the group's network (waiting on step 1). The receiving side, cursors, freshness and alerts are built.
5. **Done, then checked:** every page reads only loaded data and shows freshness and honest empty states. Validate metrics and exports with the operational owners on real data, then pilot one store.

Integration remains read-only: operational recommendations and approval UIs must not claim that ERP updates occurred. Write-back, if requested later, requires a separate scoped project and explicit authorization.
