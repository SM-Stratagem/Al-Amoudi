# Wisdom ERP integration discovery

Research date: 26 November 2026. The exact Al Amoudi ERP vendor, version, installed modules and hosting remain **unconfirmed**. Do not assume that either product below is the customer's system.

## Vendor evidence

- Versatile Information Technology describes **WISDOM 9** as a Windows client/server ERP with a VB front end and SQL backend, multiple companies/locations and reports that can be directed to Excel, Word or PDF. The vendor lists automobile spare parts among industries served. Its page does not identify Al Amoudi's actual database engine, schema, API or deployment. Sources: https://versatile-me.com/wisdom.html and https://versatile-me.com/.
- Wisdom Software Technologies markets **WisERP**, with accounting, inventory, HR and other modules. Its homepage advertises APIs but provides no confirmed API specification, supported endpoints, authentication, entitlement, deployment-version coverage, rate limits or change tracking in the public material reviewed. Its brochure advertises Excel/Word/PDF data export. Sources: https://www.wiserp.com/ and https://www.wiserp.com/WisERP.pdf.
- These are distinct vendors/products. Product names and promotional features do not establish what is licensed, installed or enabled at Al Amoudi. Obtain screenshots of About, vendor support contact, version, hosting and module list before selecting an adapter.

## Recommended route

Start with a supervised, read-only import pilot for one branch and a small agreed historical period. Ask the vendor to provide sample exports and, in parallel, confirm whether an officially supported API or reporting views are available. A scheduled, structured Excel/CSV export may be the simplest pilot if it contains stable IDs and complete data. PDF is a presentation format, not a preferred data interface. If an approved API covers the same data and supports incremental changes, use it; otherwise evaluate supported read-only reporting views over a private network with an outbound-only agent, or scheduled encrypted files via SFTP/object storage. Never expose the ERP database to the internet and never write directly to source tables. Any write-back must use an approved interface, separate credentials, explicit approval and reconciliation.

Proposed pipeline: ERP -> read-only export/API/agent -> encrypted staging -> schema mapping & validation -> quarantine invalid records -> canonical database -> reconciliation and atomic publish -> app read models. Preserve a per-batch manifest, source identifiers, cursor/watermark, timestamps, row counts and checksums. Runs must be repeatable and idempotent; use overlap windows for late edits, track deletes/cancellations and conduct periodic full reconciliation. Do not advance a checkpoint before the load commits. Expose last successful sync, age, source, row counts, failures, quarantined records and mismatch details in an admin-only area, with alerts for stale feeds and failed runs. Separate source payloads from application logs; redact credentials, raw PII and financial data from logs.

## Pilot data contract (candidate, map to actual source)

| Dataset | Grain and minimum identifiers | Examples | Initial proposed cadence |
|---|---|---|---|
| Branches and warehouses | company ID, branch ID, warehouse ID | names, active status | daily |
| Products and cross-references | company + item ID; aliases as separate rows | SKU, OEM, brand, unit, status, supersession | daily |
| Stock positions | company + warehouse + item + snapshot timestamp | on-hand, reserved, available, unit cost where authorised | 15–60 min if supported; otherwise daily |
| Sales invoices and credit notes | company + document ID + line ID | dates, item, branch, quantity, net, VAT, discounts, cost, salesperson, customer, currency | hourly or daily |
| Inventory movements | company + movement ID + line ID | receipt, issue, transfer, adjustment, quantity, event time | hourly/daily if supported |
| Purchasing | company + PO ID + line ID; receipt ID + line | supplier, item, ordered/received, ETA, status | daily |
| Customers and suppliers | company + master ID | names, status, categories; minimum contact data | daily |
| Employees / attendance | company + employee ID + event ID/date | branch, role, work date, attendance; subject to HR approval | daily |
| Budgets/targets | company + branch + period + version | sales target, expense budget | daily or on change |
| Quotes / lost sales | company + document ID + line ID | item, status, reason, date | daily if available |

Stock snapshot is a point-in-time position; transactions are events. Use source time zones and reporting cutoffs consistently. Never treat unknown costs as zero, and distinguish returns, cancellations, tax, discounts, exchange rates and changes after posting. Confirm units, currency (store precise decimals), document keys, status rules, source time zone and historical data retention before mapping. The demo's five branches, 12,500 items and financial results are synthetic assumptions, not client facts.

## Acceptance and reconciliation

1. Collect redacted examples and a data dictionary for all agreed entities. Confirm ownership, permissions, completeness and refresh constraints.
2. Import into isolated staging. Validate schema, keys, required fields, types, dates, units, currencies and referential integrity; quarantine invalid rows and expose actionable reasons. Check duplicates, referential gaps, negative quantities, stock-valuation rules and outliers with business owners; negative stock is not automatically invalid.
3. Reconcile invoice counts and net/tax/returns totals by branch/day; line totals against documents; stock quantities and valuation by branch/warehouse against signed ERP reports at the same cutoff; HR attendance and employee counts against source reports. Agree tolerance with owners before the pilot, report mismatches and do not silently publish partial data.
4. Run identical imports twice to prove idempotency; test modified/cancelled/backdated records, deletes, retry after interruption, stale feeds, permission changes, failure alerts, recovery and rollback. Sign off by finance, operations and IT. Gradually onboard more branches.
5. Replace synthetic views with real data only after production authentication, tenant/branch scoping, MCP authorization, retention, backup, monitoring, access review and security testing are in place. Dashboard outputs must label source and last successful refresh.

## Questions for the ERP provider

1. Exact product, vendor, version/build, licensed modules, instance owner, deployment (cloud/on-premise), and technical contact?
2. Supported integration methods for that specific version: APIs (OpenAPI/docs, sandbox, scopes, limits, pagination, webhooks, versioning), scheduled CSV/XLSX export, SFTP, or approved read-only reporting DB/views? Costs, licenses and support terms?
3. For every dataset above: documented schema, table/report names, stable IDs, sample exports, joins, volume, timezone, precision, date formats and access permissions? One export per entity or header/line report?
4. Incremental update fields, revision cursor, posted/unposted states, late edits, deletions, voids, returns and soft deletes? Are time-based updates reliable, and are stock snapshots consistent?
5. How are VAT, discounts, cost/landed cost, units, currency, branch transfers and accounting cutoffs represented? Which ERP reports are authoritative for reconciliation?
6. Scheduling capability and practical export frequency? Dedicated read-only service account, source throttling, network restrictions, encryption, audit logs and private connectivity? Test environment and permission to use redacted sample data?
7. Staff/attendance source: ERP or separate HR/time-clock? Identifiers and join keys? HR privacy/approval? Which records may be imported?
8. Vendor-supported paths for write-back, if ever needed? Start read-only and separately scope approvals and transactions.

## Current implementation status

The deployed app remains a public, synthetic role-selection demo. Its role selection is not real user authentication, Wisdom connection is simulated, and demo event storage is not a canonical production ERP database. No vendor connector, scheduler, ingestion endpoint, production mapping or ERP credentials exist yet. The admin panel provides limited operational request telemetry; it does not yet provide integration-run monitoring. Do not use with actual business or HR data until the controls and source contract are complete.
