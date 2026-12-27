# Wisdom ERP integration discovery

**Updated 8 December 2026.** The customer has now named the system: **Wisdom
ERP**. Read directly from the vendor's own pages, the picture is clear enough
to plan a connector, and it is not the one we hoped for.

## What Wisdom 9 actually is

**WISDOM 9 Advantage Suite**, by Versatile Information Technology LLC, Dubai
(tel 04-3887416, established 2009). Its own product page states:

| | |
|---|---|
| Architecture | 32/64-bit **client/server** |
| Front end | **Visual Basic** |
| Back end | **SQL** |
| Platform | "Windows XP upward compatibility" |
| Export formats | "View / Print / Mail / Fax", reports "directed to any printer, **PDF, Word, Excel**" |
| Modules | Financial Accounting, Inventory Control, HR/Payroll, Fixed Asset Management, PDC Management |

Their home page lists the industries they tailor for, and the first one under
Trading is **"Auto Mobile Spare Parts"**. The site's copyright reads
2012–2013.

Sources: https://versatile-me.com/wisdom.html and https://versatile-me.com/

### The answer to the two questions asked

**Is there an API?** No. Nothing on the vendor's site mentions an API, a web
service, REST, SOAP or an integration endpoint. A Visual Basic client/server
product of this vintage very rarely has one, and if a build does, it will not
be documented publicly — it has to come from Versatile in writing.

**Is the data XML?** No. The documented outputs are PDF, Word and Excel, which
are report formats, not interfaces. There is no XML export in the public
material.

**What there is instead, and it is better than either:** the back end is
**SQL**. "VB front end, SQL back end" on Windows almost always means Microsoft
SQL Server. A read-only connection to that database is the normal way this
class of system gets integrated, and it beats file exports on every axis that
matters: stable primary keys, referential integrity, incremental watermarks,
and no human remembering to run an export.

So the connector to build is a **read-only SQL connector**, not an API client
and not an XML parser.

## The one piece of XML that is coming anyway

The UAE e-invoicing mandate forces structured XML out of every ERP in the
country, Wisdom included, on a published timetable:

| Who | Appoint an Accredited Service Provider | Go live |
|---|---|---|
| Businesses with revenue ≥ AED 50m | 30 October 2026 | **1 January 2027** |
| Smaller businesses | 31 March 2027 | 1 July 2027 |
| Government | 31 March 2027 | 1 October 2027 |

> **Decided 2026-12-28:** e-invoicing is handled in Wisdom. We read the
> invoices and their e-invoicing status from Wisdom with the rest of the
> feed; no separate provider connection is built here.

The format is **PINT AE**, the UAE profile of Peppol's invoice standard, sent
as structured XML through an accredited provider, with a Tax Data Document
reported to the FTA per invoice. PDFs do not satisfy it.

Two things follow. First, **ask Al Amoudi which bracket they are in and
whether an ASP is appointed** — if revenue is over AED 50m, the go-live is
weeks away and the ASP deadline has already passed. Second, once it is
running, PINT AE gives a standardised, vendor-independent **sales invoice**
feed that we can read without Versatile's cooperation, and that is an
excellent reconciliation check against the SQL feed.

It is only invoices. It carries nothing about stock on hand, purchase orders,
supersession, fitment or lead times, which is most of what this product needs.
It supplements the SQL connector; it does not replace it.

Dates above come from secondary compliance guides that agree with each other,
not from a primary Ministry of Finance page. Confirm at mof.gov.ae before
anybody plans around them.

## The connector, concretely

This is how it was built: the app never connects to the ERP. A small reader
inside their network reads Wisdom and **pushes** batches to the app.

1. **Read-only SQL account** on the Wisdom database, restricted to the tables
   we agree. Never the application's own login, never write access.
2. **Outbound-only reader** inside their network. The ERP database is never
   exposed to the internet; the reader only makes HTTPS calls out.
3. The reader sends each batch to `POST /api/data/ingest/batch` with an
   ingest-only API key. The receiving side is built (`server/ingest.ts`):
   every row is staged, checked, published idempotently, and held in
   quarantine with a reason when it cannot be placed. The batch format,
   idempotency, voids and quarantine are in [WISDOM-CONNECT.md](WISDOM-CONNECT.md).
4. **Watermark per table** (`updated_at` or an identity column) kept by the
   reader, with an overlap window for late edits; a batch sent twice is
   recognised by its id and answered from the first run.
5. **PINT AE invoice XML** as a second feed when e-invoicing goes live, and as
   the reconciliation source for sales.

### What to ask Versatile, in one email

1. Which SQL engine and version, and is a read-only account supported under
   our licence?
2. A data dictionary for: items, stock by location, sales invoice headers and
   lines, purchase orders and receipts, customers, suppliers, and any
   supersession or cross-reference table.
3. Is there a documented API or web service in any build of Wisdom 9? If yes,
   the specification.
4. How are deletions, voids, credit notes and backdated edits represented —
   hard delete, status flag, or reversing entry?
5. Which columns reliably change when a row changes, for incremental reads?
6. Is there a test or copy environment we may read against first?

A read-only SQL account and a data dictionary are enough to start. Everything
else can follow.

---

# Earlier research (26 November 2026)

Kept for the reasoning and the data contract, which still stand. The vendor
question below is now settled: it is Versatile's WISDOM 9.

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

Stock snapshot is a point-in-time position; transactions are events. Use source time zones and reporting cutoffs consistently. Never treat unknown costs as zero, and distinguish returns, cancellations, tax, discounts, exchange rates and changes after posting. Confirm units, currency (store precise decimals), document keys, status rules, source time zone and historical data retention before mapping. The figures in the original demo (five branches, 12,500 items) were synthetic assumptions, not client facts; the product now starts empty and holds only what is loaded.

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

Updated December 2026; [CHANGELOG.md](../CHANGELOG.md) has the detail.

- **Built:** real sign-in (username or phone, one-time codes, two-step),
  roles with company, region and store limits, the ingestion endpoint with
  staging, idempotency, quarantine and undo (`server/ingest.ts`), background
  jobs, an audit trail, backups and integration-run monitoring in the Data
  Centre and /admin. A new database starts empty.
- **Not built:** the reader inside the group's network that reads Wisdom
  and sends the batches. It waits on Versatile and Al Amoudi IT for the SQL
  Server version, a read-only login and the data dictionary (§8 of
  [WISDOM-CONNECT.md](WISDOM-CONNECT.md)).
