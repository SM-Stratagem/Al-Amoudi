# Connector adapters

Empty on purpose. No real system is connected yet — see
[`docs/INTEGRATIONS.md`](../../docs/INTEGRATIONS.md) for why, and
[`docs/wisdom-integration-discovery.md`](../../docs/wisdom-integration-discovery.md)
for what is still unconfirmed about the ERP.

One file per external system, named for its key in the `connectors` table:

```ts
// server/connectors/erp.ts
import type { Store } from "../db.ts";

export interface RunResult {
  rowsIn: number;
  rowsMatched: number;
  /** Rows whose columns did not map. They go to `unmatched`, never dropped. */
  unmatched: Array<{ reason: string; row: Record<string, unknown> }>;
}

/** Read from the external system into our tables. */
export async function pull(store: Store, config: Record<string, unknown>): Promise<RunResult>;

/** Optional. Only called when the connector row has write_enabled = 1. */
export async function push(store: Store, config: Record<string, unknown>): Promise<RunResult>;
```

What an adapter must do, because the rest of the product assumes it:

- Read field names through `connector_mappings`, not hard-coded. The customer's
  column names are theirs.
- Put anything it cannot map into `unmatched` with a reason. Never guess a
  column and never drop a row silently.
- Record the run in `connector_runs` with the row count, duration, outcome and
  the reason on failure.
- Take credentials from the encrypted `config`, decrypted by
  [`../crypto.ts`](../crypto.ts). Never log one.
- Be re-runnable. The same file or the same window imported twice must not
  double-count; `imports.fingerprint` is there for this.
