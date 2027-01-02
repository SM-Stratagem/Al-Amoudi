# API contract

Every page reads through one gateway. There is no second way in.

```
page → lib/sx/api.ts → /api/data/[...path] → server/gateway.ts → server/modules/<module>.ts
```

The same modules are served without Next.js by `server/standalone.ts` on
`/api/sx/*`; `npm run engine` starts it. That is the proof the engine and the
dashboard are genuinely separable, not just arranged to look it.

**This file is generated.** Run `npm run docs:api` after changing a route.

- 295 routes across 55 modules — 179 reads, 116 writes.
- Routes are exact. There are no path parameters: identifiers go in the query
  string (`?part=...`), so every route string is greppable.
- Every handler begins with `u.need(req, "<permission>")`. Permission is
  checked on the server, before any query runs. The browser is never trusted.
- Reads are scoped by `u.locationScope()` / `u.customerScope()` and then
  redacted by `u.redact()`, which strips cost, margin, stock value and
  provision for anyone without `cost.view`. The figures do not reach the
  browser at all — they are not hidden in CSS.
- A figure nobody can work out comes back `null` with a `reason`, never `0`.
  A whole panel that cannot be built comes back `{ available: false, reason }`.
- Writes carry an `Idempotency-Key`; a retry returns the first answer rather
  than making a second record. Every write is audited with who, their role,
  the target and the outcome — refusals included.

## Shape of an answer

```jsonc
{
  "rows": [ /* ... */ ],
  "total": 1284,            // the full count, not the page's length
  "asOf": "2026-12-07",     // what the figures are current to
  "truncated": false
}
```

Errors are plain: `{ "error": "Choose a part first." }` with 400, 403 or 404.
A 500 says `"Something went wrong at our end. Try again."` and nothing more —
the detail goes to the audit log.

## Routes

### account — audit action `account`

- `GET account/me`
- `GET auth/demo`
- `POST account/password`
- `POST account/phone/code`
- `POST account/phone/confirm`
- `POST account/sign-out-device`
- `POST account/two-step`
- `POST auth/forgot`
- `POST auth/reset-with-code`
- `POST auth/set-password`
- `POST auth/sign-in`
- `POST auth/sign-out`

### admin — audit action `admin`

- `GET admin/ai-run`
- `GET admin/ai-usage`
- `GET admin/errors`
- `GET admin/status`
- `GET admin/uploads`
- `POST admin/self-check`

### ageing — audit action `ageing`

- `GET ageing/buckets`
- `GET ageing/cover`
- `GET ageing/eo`
- `GET ageing/overview`

### analytics — audit action `analytics`

- `GET sales/by-store`
- `GET today`
- `GET today/freshness`
- `GET today/panels`
- `GET today/prefs`
- `PUT today/prefs`

### assistant — audit action `assistant`

- `DELETE assistant/history`
- `GET assistant/history`
- `GET assistant/starters`
- `GET insights`
- `POST assistant/ask`
- `POST insights`

### audit — audit action `audit`

- `GET audit/health`
- `GET audit/locked`
- `GET audit/log`

### boardroom — audit action `boardroom`

- `GET insights/board`

### budgets — audit action `budgets`

- `GET budgets/list`
- `GET budgets/choices`
- `GET budgets/costs`
- `GET budgets/held`
- `POST budgets`
- `POST budgets/costs`
- `POST budgets/suggest`

### companies — audit action `companies`

- `GET companies/list`
- `GET companies/one`
- `GET companies/overview`

### config — audit action `config`

- `GET branding`
- `GET settings`
- `GET settings/history`
- `POST settings/reset`
- `PUT settings`

### connectors — audit action `connectors`

- `GET connectors/list`
- `GET connectors/one`
- `PUT connectors/mapping`
- `PUT connectors/one`

### credit — audit action `credit`

- `GET credit/customer`
- `GET credit/list`
- `GET credit/overview`

### crm — audit action `crm`

- `GET accounts/list`
- `GET crm/followups`
- `GET customers/one`
- `GET customers/scorecard`
- `POST crm/activity`
- `POST crm/correct`
- `PUT crm/correct`

### datacentre — audit action `data`

- `GET data/erp`
- `GET data/export`
- `GET data/feeds`
- `GET data/history`
- `GET data/unmatched`
- `POST data/import`
- `POST data/unmatched`
- `PUT data/history`

### expected — audit action `expected`

- `GET expected/customers`
- `GET expected/parts`

### exporter — audit action `export`

- `GET export/all`
- `GET export/csv`
- `GET export/datasets`

### fillrate — audit action `fillrate`

- `GET fill-rate/first-pick`
- `GET fill-rate/new-lines`
- `GET fill-rate/overview`
- `GET fill-rate/part`
- `POST fill-rate/target`

### fitment — audit action `fitment`

- `GET fitment/engines`
- `GET fitment/gaps`
- `GET fitment/makes`
- `GET fitment/models`
- `GET fitment/parts`
- `GET fitment/vehicles`
- `GET fitment/vin`
- `GET fitment/years`

### glossary

- `GET glossary`

### hr — audit action `hr`

- `GET hr/attendance`
- `GET hr/leave`
- `GET hr/overview`
- `GET hr/people`
- `GET hr/person`
- `GET hr/places`
- `GET hr/trends`
- `POST hr/attendance/mark`
- `POST hr/leave/change`
- `POST hr/leave/decide`
- `POST hr/leave/request`
- `POST hr/person/create`
- `POST hr/person/leaver`
- `POST hr/person/save`

### ingest — audit action `ingest`

- `GET ingest/contract`
- `GET ingest/cursors`
- `GET ingest/freshness`
- `GET ingest/quarantine`
- `GET ingest/status`
- `POST ingest/batch`
- `POST ingest/dismiss`
- `POST ingest/key`
- `POST ingest/key/revoke`
- `POST ingest/retry`
- `PUT ingest/company-code`
- `PUT ingest/settings`
- `PUT ingest/store-code`

### kpi — audit action `kpi`

- `DELETE kpi/assign`
- `GET kpi/mine`
- `GET kpi/overview`
- `POST kpi/assign`
- `POST kpi/measure`
- `POST kpi/standard`

### lifecycle — audit action `lifecycle`

- `GET lifecycle/setup`
- `GET lifecycle/wipe`
- `POST lifecycle/setup`
- `POST lifecycle/wipe`

### locations — audit action `locations`

- `GET locations/list`
- `POST locations/import`
- `POST locations/one`
- `POST locations/source-rules`
- `PUT locations/one`

### lostsales — audit action `lostsales`

- `GET lost-sales/estimated`
- `GET lost-sales/range-gaps`
- `GET lost-sales/reasons`
- `GET lost-sales/recorded`
- `GET lost-sales/summary`
- `POST lost-sales`

### maintenance — audit action `maintenance`

- `GET maintenance/audit`
- `GET maintenance/backup`
- `GET maintenance/backup/status`
- `GET maintenance/errors`
- `GET maintenance/health`
- `GET maintenance/jobs`
- `GET maintenance/locked`
- `GET maintenance/mode`
- `GET maintenance/sessions`
- `POST maintenance/errors/clear`
- `POST maintenance/jobs/run`
- `POST maintenance/sessions/revoke`
- `POST maintenance/unlock`
- `PUT maintenance/mode`

### map — audit action `map`

- `GET map/points`

### messaging — audit action `messaging`

- `DELETE account/push`
- `GET account/push`
- `GET messaging/log`
- `GET messaging/status`
- `GET push/key`
- `POST account/push`
- `POST account/push/test`
- `POST messaging/test`
- `POST messaging/vapid`

### msl — audit action `msl`

- `DELETE msl/rules`
- `GET msl/below`
- `GET msl/rules`
- `GET msl/suggest`
- `POST msl/rules`

### notifications — audit action `notifications`

- `GET notifications`
- `PUT notifications`

### opportunity — audit action `opportunity`

- `GET opportunities/depot-excess`
- `GET opportunities/returns-reduction`
- `GET opportunities/summary`

### owner — audit action `owner`

- `GET owner/board`

### parts — audit action `parts`

- `GET parts/classes/preview`
- `GET parts/filters`
- `GET parts/list`
- `GET parts/one`
- `POST parts/classes/apply`
- `PUT parts/one`

### people — audit action `people`

- `DELETE people/networks`
- `GET people/clock`
- `GET people/inbox`
- `GET people/me`
- `GET people/networks`
- `POST people/clock/correct`
- `POST people/clock/review`
- `POST people/clock/void`
- `POST people/login`
- `POST people/me/clock`
- `POST people/me/leave`
- `POST people/me/leave/cancel`
- `POST people/me/papers`
- `POST people/me/papers/cancel`
- `POST people/networks`
- `POST people/papers/update`
- `POST people/position`

### pipeline — audit action `pipeline`

- `GET pipeline/buffer`
- `GET pipeline/cdc-depot`
- `GET pipeline/group-lead-times`
- `GET pipeline/locations`
- `GET pipeline/modes`
- `PUT pipeline/group-lead-times`

### platform — audit action `platform`

- `DELETE platform/errors`
- `GET agent/manifest`
- `GET keys/list`
- `GET platform/overview`
- `GET platform/roles`
- `GET platform/routes`
- `POST keys/create`
- `POST keys/revoke`

### pricing — audit action `pricing`

- `GET prices/deductions`
- `GET prices/history`
- `GET prices/list`
- `GET prices/matrix`
- `POST prices`
- `PUT prices/deductions`

### priority — audit action `priority`

- `GET priority/list`
- `GET priority/lists`

### quality — audit action `quality`

- `GET quality/checks`
- `GET quality/coverage`
- `GET quality/gaps`
- `GET quality/score`
- `POST quality/acknowledge`

### rbac — audit action `rbac`

- `GET me`
- `GET rbac/people`
- `GET rbac/permissions`
- `GET rbac/roles`
- `POST rbac/people`
- `PUT rbac/people`
- `PUT rbac/roles`

### reorder — audit action `reorder`

- `GET reorder/sheet`
- `GET reorder/suppliers`
- `GET reorder/why`
- `GET replenishment/review`
- `POST reorder/approve`
- `POST reorder/fill-to-target`
- `POST reorder/fit-to-budget`
- `POST reorder/replan`
- `PUT reorder/draft`

### returns — audit action `returns`

- `GET returns/cores`
- `GET returns/overview`
- `PUT returns/cores`

### salesmen — audit action `salesmen`

- `GET salesmen/daily`
- `GET salesmen/month`
- `GET salesmen/one`

### scheme

- `GET scheme/person`

### search — audit action `search`

- `GET search`

### shipments — audit action `shipments`

- `GET shipments/list`
- `GET shipments/one`
- `POST shipments`
- `PUT shipments`

### skus — audit action `skus`

- `GET skus/lists`
- `GET skus/track`
- `POST skus/list`
- `POST skus/list/add`
- `POST skus/list/delete`
- `POST skus/list/remove`
- `POST skus/lost-sales`
- `POST skus/resolve`

### stock — audit action `stock`

- `GET stock/branch`
- `GET stock/locations`
- `GET stock/overview`
- `GET stock/part`
- `GET stock/search`

### supersession — audit action `supersession`

- `GET supersession/chain`
- `GET supersession/loops`

### supply — audit action `supply`

- `GET suppliers/list`
- `GET suppliers/one`
- `PUT suppliers/lead-times`
- `PUT suppliers/one`

### tasks — audit action `tasks`

- `GET tasks/list`
- `GET tasks/one`
- `GET tasks/people`
- `GET tasks/recurring`
- `POST tasks`
- `POST tasks/comment`
- `POST tasks/recurring`
- `PUT tasks`
- `PUT tasks/recurring`

### tracker — audit action `tracker`

- `GET tracker/lead-times`
- `GET tracker/orders`

### transfer — audit action `transfer`

- `GET transfers/list`
- `GET transfers/locate`
- `GET transfers/suggested`
- `POST transfers`
- `PUT transfers`

### trends — audit action `trends`

- `GET categories/list`
- `GET categories/one`
- `GET compare`
- `GET sales/summary`
- `GET trends/explore`
- `GET trends/gallery`
- `GET trends/options`

### uploads — audit action `data`

- `GET sales/reports`
- `POST data/upload`

