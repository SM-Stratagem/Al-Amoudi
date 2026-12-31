# The Wisdom reader

A small program that runs **inside the company's network**, reads the Wisdom
ERP (read only) and sends what changed to ESSAY Control Center. The contract it
sends to is in [docs/WISDOM-CONNECT.md](../docs/WISDOM-CONNECT.md).

Everything about Wisdom lives in one settings file. The table and column names
in `reader.example.json` are **placeholders**: they are replaced with Wisdom's
real ones once Versatile sends the data dictionary. No code changes.

## Set-up, once

1. Install Node.js 20 or later on a machine that can reach the Wisdom SQL Server.
2. Copy this folder there. Run `npm install mssql` in it.
3. Copy `reader.example.json` to `reader.json`. Fill in the SQL Server name,
   database and the read-only login, and correct each query and column map.
4. In ESSAY: Data → Reader keys → make a key. Set it and the database password
   as environment variables: `WISDOM_READER_KEY` and `WISDOM_DB_PASSWORD`.
5. In ESSAY: Admin → Locations, give each shop its Wisdom store code.

## Run it

```
node wisdom-reader.mjs --config reader.json --dry-run     # reads and checks, sends nothing; writes the batches to ./dry-run
node wisdom-reader.mjs --config reader.json --backfill 2026-01   # the first load, from that month
node wisdom-reader.mjs --config reader.json               # afterwards: only what changed
```

Schedule the last line every 15 minutes (Windows Task Scheduler). It remembers
where it got to in `reader-state.json`; a run that fails sends the same batches
again next time, and the server never counts a row twice.

## Trying it without Wisdom

`node simulate.mjs --out ./sim` writes a folder of CSV files shaped like an ERP
export (four companies, their shops, items, a year of sales). `reader.sim.json`
reads that folder. Use it to try the whole path against a test site.

## What each map entry can be

| Entry | Meaning |
|---|---|
| `"DocNo"` | take that column |
| `{ "const": "RDS" }` | a fixed value (a company that has its own database) |
| `{ "column": "DocType", "values": { "INV": "invoice" } }` | translate Wisdom's codes |
| `{ "column": "Qty", "negate": true }` | flip a sign |
| `{ "column": "Cost", "abs": true }` | drop a sign |

`zeroIsUnknown` lists fields where Wisdom stores 0 for "not known": they are
sent as unknown, never as zero. `@cursor` and `@from` in a query are filled in
by the reader (the last row version sent, and the backfill month).
