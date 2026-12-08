# Integrations

## Where this stands today

**Nothing is connected to a live system, and that is deliberate.**

[`docs/wisdom-integration-discovery.md`](wisdom-integration-discovery.md)
records what is known about Al Amoudi's ERP. As of 8 December 2026 the system
is confirmed as **WISDOM 9**, by Versatile Information Technology LLC, Dubai:
a Visual Basic client/server application with a **SQL** back end, whose
documented exports are PDF, Word and Excel. It has **no published API and no
XML interface**.

So the connector to build is a read-only SQL connector, not an API client.
What is still missing is the part only Versatile or Al Amoudi's IT can supply:
the SQL engine and version, a read-only account, and a data dictionary.
Building an adapter against a guessed schema produces code that looks finished
and cannot be tested.

So the product ships with the connector framework real and the connectors
switched off. The ERP and CRM entries exist, show `unconfigured`, and say why —
"Vendor API documentation not received". File import is the one connector that
works, because a CSV is a CSV whatever the ERP turns out to be.

```
erp          unconfigured   Vendor API documentation not received
wisdom-crm   unconfigured   Vendor API documentation not received
file         connected      Excel / CSV imports
```

Every figure in the running demo comes from the seeded dataset in
[`seed/`](../seed), not from a customer system.
[`docs/screen-and-data-readiness.md`](screen-and-data-readiness.md) lists, per
screen, what real data each one needs before it means anything.

## What is already built, so an adapter is small

### Field mapping

A connector does not require the customer's field names to match ours. The
mapping table holds `ourField → theirField` per data kind, editable on
Settings → Integrations. An import against an unmapped column lands in
**unmatched** rather than being dropped or guessed into the wrong column, and
the Data Centre page lists what did not match and how many rows it affected.

### Credentials

Credentials are encrypted at rest with AES-256-GCM
([`server/crypto.ts`](../server/crypto.ts)), keyed from `PF_SECRET_KEY`. A
stored secret is never returned to the browser — `SecretField` shows whether
one is set and lets you replace it, and the value itself only ever moves
server-side. With no `PF_SECRET_KEY` configured the key is per-process, so a
secret written before a restart cannot be read after one: the right failure for
a demo with no key, and a loud one.

### Runs, idempotency and audit

Every import is a run with a row count, a duration, an outcome and a reason
when it failed. Runs carry a fingerprint, so re-uploading the same file is
recognised rather than double-counted. Every write a connector makes is audited
with who or what made it.

### Scheduling

[`server/jobs.ts`](../server/jobs.ts) holds the job definitions with their
intervals; System status shows each one's last run, duration and outcome,
including the ones that have never run. A job that silently stopped is the
failure mode worth surfacing, so a `null` last-run shows as "never run", not as
a blank.

## Adding a real connector

When the ERP is confirmed, the work is one file:

1. Write `server/connectors/<key>.ts` exporting `pull()` and, if it writes
   back, `push()`. Both take the store and the connector's config row.
2. Add the key and label to the connectors table.
3. Map the fields on Settings → Integrations.
4. Turn it on.

No page changes. The pages read the gateway, the gateway reads the tables, and
the connector fills the tables. That is the whole reason for the one-gateway
rule in [API-CONTRACT.md](API-CONTRACT.md).

## What would need deciding first

These are the questions an adapter cannot answer for itself, listed so they can
be asked in one conversation rather than discovered one at a time:

- **Direction.** Read-only to start, or does Al Amoudi Control Center write orders back?
  The framework supports both; `write_enabled` is off on every connector until
  somebody decides.
- **Cadence.** A nightly snapshot, or near-live. Snapshot is simpler and is
  what the freshness strip on every page is designed to show honestly.
- **The key.** Which field is the real part number — the ERP's internal id, the
  manufacturer number, or the branch's own code. Supersession makes this worse
  than it sounds, and getting it wrong is not recoverable by re-importing.
- **Who owns a conflict.** When the ERP and Al Amoudi Control Center disagree about on-hand
  stock, which one is right, and does the other get corrected automatically.
