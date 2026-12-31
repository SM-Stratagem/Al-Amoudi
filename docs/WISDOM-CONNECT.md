# Connecting Wisdom 9

This is the contract between the **reader** — a small program on Al Amoudi's
network that reads Wisdom 9's SQL Server with a read-only account — and the
Control Center. Wisdom has no API, so nothing calls into Wisdom: the reader
pulls from its database and **pushes batches** to one endpoint. Nothing is ever
written back to Wisdom.

The code is `server/ingest.ts` (the pipeline) and `server/modules/ingest.ts`
(the routes). The live field list is always `GET /api/data/ingest/contract`;
this page explains it.

## 1. Authentication

1. Someone with **Settings** and **Data Centre** access opens
   *Data Centre → Wisdom → Reader keys*, names the key after the machine that
   will use it, and presses **Make a key**. The key (`pf_live_…`) is shown
   once and never again; only its hash is kept.
2. The reader sends it on every request:

   ```
   POST /api/data/ingest/batch
   Authorization: Bearer pf_live_…
   Content-Type: application/json
   ```

What the key can do:

- It carries one permission, `ingest.push`. That permission is held by no
  person's role. The key cannot read any page, and every other route answers
  403.
- It writes only to the companies its maker can see. A row for another
  company is quarantined ("outside what this key may write to").
- It stops working if its maker loses Data Centre access, or when it is
  withdrawn on the panel. At most five keys can be live at once.

## 2. The batch

```json
{
  "kind": "sales",
  "batchId": "sales:RDS:2026-12-15T06:00",
  "sentAt": "2026-12-15T06:00:04+04:00",
  "cursor": "0x00000000001F3A2B",
  "rows": [ { … }, { … } ]
}
```

| Field | Required | Meaning |
|---|---|---|
| `kind` | yes | `stores`, `items`, `stock`, `sales`, `movements`, `customers`, `suppliers`, `employees` or `attendance`. |
| `batchId` | yes | Up to 120 characters from `A–Z a–z 0–9 . : - _ /`. **The same rows must always carry the same id.** |
| `sentAt` | no | When the reader built the batch, with its timezone. |
| `cursor` | no | The reader's own watermark (a rowversion, a timestamp, a document number). It is stored once the batch publishes and returned by `GET ingest/cursors`, so a reader that loses its state can resume from it. |
| `final` | no | Stock only: `true` means the batch is the **whole** snapshot for the stores in it. Any Wisdom stock line at those stores not in the batch is set to 0. |
| `rows` | yes | Up to 5,000 rows. |

Rules for every kind:

- `company` is on every row: our code (`RDS`, `MZY`, `ALA`, `MRS`), or
  Wisdom's company id once it is set on the panel (*Companies*).
- Dates are `YYYY-MM-DD` in Dubai time. Timestamps carry a timezone
  (`2026-12-15T06:00:00+04:00` or `…Z`). A timestamp without one is refused.
- Numbers are JSON numbers, or plain decimal strings (`"12.50"`). No thousands
  separators, no currency symbols.
- **Unknown is null, never 0.** Leave out a cost or a credit limit Wisdom does
  not hold; do not send 0.
- Store codes are Wisdom's. Each of our stores takes its Wisdom code on the
  panel (*Stores → Wisdom code*). Codes are looked up **within the company**,
  because Wisdom's "01" repeats in every company. A store with no Wisdom code
  set is matched on our own code.
- Item codes are matched to our part number exactly, then upper-cased, then by
  barcode, then by a match a person made in *Unmatched items*.

### One example per kind

**stores** — Wisdom's list, so an unmapped store shows up with its name.
Identity: company + storeCode.

```json
{ "company": "RDS", "storeCode": "01", "name": "Main store", "active": true }
```

**items** — the part master. Identity: itemCode (items are shared by the
group).

```json
{ "company": "RDS", "itemCode": "OF-100", "name": "Oil filter", "group": "Filters",
  "brand": "Bosch", "barcode": "4047024", "unit": "EA", "supplierCode": "S-BOSCH",
  "listPrice": 25, "tradePrice": 21, "cost": 10, "supersededBy": null }
```

**stock** — on hand per store, as a snapshot. Identity: company + storeCode +
itemCode. An older snapshot never overwrites a newer one.

```json
{ "company": "RDS", "storeCode": "01", "itemCode": "OF-100", "onHand": 12,
  "onOrder": 40, "allocated": 2, "snapshotAt": "2026-12-15T06:00:00+04:00" }
```

**sales** — invoice and credit note lines. Identity: company + docType + docNo
+ lineNo. Values exclude VAT, after discount. A credit note line has negative
`qty`, `netValue` and `cost`.

```json
{ "company": "RDS", "docType": "invoice", "docNo": "INV-88412", "lineNo": "3",
  "date": "2026-12-14", "storeCode": "01", "itemCode": "OF-100", "qty": 4,
  "netValue": 100, "cost": 40, "customerCode": "C0193", "salesmanCode": "E017" }
{ "company": "RDS", "docType": "credit", "docNo": "CRN-1022", "lineNo": "1",
  "date": "2026-12-14", "storeCode": "01", "itemCode": "OF-100", "qty": -1,
  "netValue": -25, "cost": -10, "customerCode": "C0193" }
```

**movements** — receipts, issues, transfers, adjustments. Identity: company +
docType + docNo + lineNo. `qty` is signed by its effect on the shelf. A
transfer is two lines, one per store.

```json
{ "company": "RDS", "docType": "TRF", "docNo": "T-311", "lineNo": "1",
  "date": "2026-12-14", "storeCode": "01", "itemCode": "OF-100",
  "type": "transfer", "qty": -6, "cost": 60 }
```

**customers** — Identity: company + customerCode. Kept as
`<company>-<code>`, so two companies' codes never collide.

```json
{ "company": "RDS", "customerCode": "C0193", "name": "Al Noor Garage",
  "type": "garage", "region": "Sharjah", "creditLimit": 50000,
  "creditUsed": 12000, "overdue": 0, "terms": "30 days", "active": true }
```

**suppliers** — Identity: supplierCode (shared by the group).

```json
{ "company": "RDS", "supplierCode": "S-BOSCH", "name": "Bosch Middle East",
  "country": "AE", "currency": "AED", "terms": "60 days", "active": true }
```

**employees** — Identity: company + employeeCode, kept as `<company>-<code>`.
Wisdom adds and updates people; it never makes app accounts.

```json
{ "company": "RDS", "employeeCode": "E017", "name": "Rashid K.",
  "storeCode": "01", "role": "salesman", "isSalesman": true,
  "startedOn": "2021-03-01", "endedOn": null, "phone": "+9715…" }
```

**attendance** — Identity: company + employeeCode + date. A day recorded in
the app (a check-in, an approved leave) is never overwritten by Wisdom.

```json
{ "company": "RDS", "employeeCode": "E017", "date": "2026-12-14",
  "status": "present", "hours": 9, "lateMinutes": 5 }
```

## 3. Idempotency and voids

- **Same batchId, same rows:** the stored answer comes back with
  `"replayed": true`. Nothing is written. Safe to retry after a timeout.
- **Same batchId, different rows (or kind):** `409`. Give new rows a new id.
- **Same batchId while it is still running:** `409`; send again in a minute.
  A batch that failed can be sent again under the same id.
- **The same rows in a new batch:** every row is keyed by its identity, so
  rows that match what is held count as `unchanged` and write nothing.
  Resending a whole day is safe.
- **A changed row** (a corrected invoice line) is updated in place.
- **A deleted or cancelled row:** send its identity fields with
  `"void": true`. A sales or movement line is removed. An item becomes
  obsolete, a customer inactive, a supplier inactive, an employee left. A
  stock line goes to 0. Voiding something already gone counts as `unchanged`.

```json
{ "company": "RDS", "docType": "invoice", "docNo": "INV-88412", "lineNo": "3", "void": true }
```

After any sales or movements batch, the monthly figures (`fact_month`) for
exactly the months and stores it touched are rebuilt in the same transaction.
Every sales page agrees with the batch as soon as it answers.

## 4. What comes back

`200` with:

```json
{
  "batchId": "sales:RDS:2026-12-15T06:00", "kind": "sales", "runId": 412,
  "replayed": false,
  "outcome": "partial",
  "rows": { "in": 1200, "published": 1180, "unchanged": 18, "voided": 0, "quarantined": 2, "zeroed": 0 },
  "quarantine": [
    { "row": 17, "reason": "unknown store code BR7 — set its ERP code in Settings → Locations" },
    { "row": 912, "reason": "unknown item 41-110X — send it in an items batch first, or match it in Data Centre → Unmatched items" }
  ],
  "months": ["2026-12"], "stores": ["RDS-01", "RDS-BR"],
  "cursor": "0x00000000001F3A2B", "durationMs": 840,
  "message": "1,180 rows published, 18 unchanged, 2 held in quarantine."
}
```

`outcome` is `published`, `partial` (some held), `quarantined` (all held),
`unchanged` or `empty`. `quarantine` lists the first 100 held rows; row
numbers count from 1 in the order sent. **Good rows are published even when
others are held.** The batch is one transaction, so either all its good rows
go in or none do.

### Errors

| Status | When |
|---|---|
| 400 | The envelope is wrong: unknown `kind`, missing `batchId`, `rows` not a list, `final` on a kind other than stock. The message says which. Row problems are never a 400; they are quarantined. |
| 401 | No key, or a key that is unknown, withdrawn or expired. |
| 403 | A key used on any route other than `ingest/…`, or a person's session on `ingest/batch`. |
| 409 | A batchId reused with different rows, or one still running. |
| 413 | More than 5,000 rows, or a body over 4 MB. Split the batch. |
| 5xx | Our fault. The batch is marked failed and can be sent again under the same id. |

Every error is JSON: `{ "error": "A plain sentence." }`.

## 5. Quarantine

A row that cannot go in as sent is **held**, not dropped and not guessed. The
reasons a person sees:

- `unknown store code X — set its ERP code in Settings → Locations`
- `unknown item X — send it in an items batch first, or match it in Data Centre → Unmatched items`.
  The code also goes on the *Unmatched items* list.
- `unknown company "X" — …` — set Wisdom's company id on the panel.
- `company X is outside what this key may write to` (or `store X …`)
- A field problem: `qty is not a number ("abc")`,
  `date must be a date written YYYY-MM-DD`, `a credit note line must have a negative qty`,
  `netValue has the opposite sign to qty`, …
- `the same company + docType + docNo + lineNo as row 12 of this batch`. The
  first copy goes in; the later one is held.

The workflow, all on *Data Centre*:

1. **Wisdom → Held back** groups the held rows by reason.
2. Fix the reason: set the store's Wisdom code, set the company id, match the
   item, or have Wisdom send the items batch.
3. **Retry all** (or tick rows on **Quarantine** and **Retry**). Each row is
   checked again against today's mappings. Rows that pass are published, and
   their months are rebuilt. Rows that still fail stay held with their new
   reason.
4. **Dismiss** a row that should never go in. It stays on record as
   dismissed. If Wisdom sends it again it is checked afresh.

Held rows stay until they are retried or dismissed. Wisdom rows that went
in, and dismissed ones, are kept for 14 days and then cleared. Table
uploads in *Data Centre → Upload* use the same pipeline and the same
quarantine, and their held rows keep the upload's id, so undoing the upload
also takes them away.

## 6. Freshness

- *Data Centre → Wisdom* shows each kind's last sync, rows and held count, and
  each store's last sync. A kind or store with nothing for longer than the
  setting (default 26 hours, 1–336) is marked **Out of date**.
- The home page's freshness strip shows `Last Wisdom sync: <time> (<n> rows)`
  for the reader's own stores, and names the quiet stores.
- `GET ingest/status` (Data Centre access) and `GET ingest/freshness` hold the
  same figures for other tools.

## 7. Suggested schedule

| Kind | When | Batch |
|---|---|---|
| items, suppliers, customers, employees, stores | nightly, changed rows | by rowversion or modified date |
| sales, movements | every 15–60 min | by posting rowversion. Resend the last day nightly to catch late edits. |
| stock | nightly per company | `final: true`, one batch per store or per company |
| attendance | nightly | yesterday and any day edited since |

## 8. The reader, and trying it before Wisdom is connected

The reader is built: [`reader/wisdom-reader.mjs`](../reader/wisdom-reader.mjs),
with its settings in `reader.json` (one query and one column map per kind).
`reader/simulate.mjs` writes a folder of exports shaped like an ERP's, and
`server/reader.test.ts` runs them through the reader into the figures. When
the login and the data dictionary arrive, only the queries and maps change.
See [`reader/README.md`](../reader/README.md).

## 9. One source per shop

From the first day Wisdom has sent a shop's sales, Wisdom alone holds that
shop's sales from that day on. Lines loaded earlier from a file or the ledger
for those days are removed when the Wisdom batch publishes, and the months are
summed again. A later file for those days is refused line by line ("Wisdom
holds RDS-01's sales from 2026-10-01 onwards"). The same holds for stock
movements. Days before Wisdom's first day keep whatever loaded them, so a
backfill can go back month by month.

## 10. Stock snapshots in several batches

A store with more than 5,000 lines sends its snapshot as several batches;
`final: true` goes on the last. Give every batch of one snapshot the same
`snapshotAt` (the reader does). A line is treated as "not in this snapshot",
and set to 0, only when its own snapshot is more than two hours older than the
final batch, so the batches must arrive within two hours of each other. A
whole snapshot is the shelf: a line an older source held (the ledger's
estimate, a file's count) that the snapshot does not list goes to 0 too.

## 11. Control totals: does it agree with Wisdom?

After each sales run the reader posts its own sums:

```
POST /api/data/ingest/control
{ "kind": "sales", "totals": [ { "company": "RDS", "storeCode": "01", "month": "2026-12", "lines": 1840, "qty": 5210, "netValue": 412300.50 } ] }
```

Data Centre → **Check the figures** sets them beside what we hold, shop by
shop and month by month, with the difference. A person can type a total in
from a Wisdom report too. A line held in quarantine shows up there as exactly
its value missing. The same screen shows each shop's last day of sales, last
stock count and rows held back; the "Quiet feeds" job tells the people who
manage data, once a day, when a shop Wisdom feeds has sent no sales for
longer than the stale setting.

## 12. Open questions for Versatile

1. Which SQL Server version is it, and can we have a read-only login limited
   to views made for this?
2. Is there a `rowversion` or a reliable last-modified column on invoice,
   credit note, transfer and item tables? Without one, the reader resends a
   window of days and relies on idempotency.
3. How does Wisdom delete or cancel a posted document: a status flag, a
   reversing document, or a hard delete? Hard deletes need a deletion log, or
   the reader cannot send `void`.
4. Are invoice values stored before or after VAT and header discount? Is the
   header discount spread over lines?
5. Which cost is on a sales line: average at the time, standard, or landed?
6. Is a branch transfer one document with two stores, or two documents?
7. Do the company and store codes differ between companies' databases? Is
   there one database per company or one for all?
8. Is attendance in Wisdom, or in a separate time clock?
9. What timezone are document timestamps stored in?
10. Can we have a test copy or a redacted extract to check this contract
    against before the reader goes live?
