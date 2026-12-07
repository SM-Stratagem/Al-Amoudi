# Al Amoudi Control Centre

A Cloudflare Workers / D1 **synthetic demonstration**, with a bundled JavaScript frontend, simulated Wisdom ERP and read-only MCP tools. This repository is the development foundation; it is not a production ERP or a secure multi-user business system.

## Development and verification

Requires Node.js 24. Run `npm ci`, then `npm test` (builds `dist/server/index.js` and runs the test suite). `npm run build` builds the worker bundle. Source is in `src/`; data generators are in `model.js` and `modules.js`. Database setup is in `drizzle/0001_demo.sql` and `0002_sessions.sql`. The operational log table is initialized on first use. CI builds and tests each push and pull request.

## Sites deployment

The existing Sites project is identified in `.openai/hosting.json`; it binds the D1 database as `DB`. Builds require `node build.mjs`; deployment packages must include `.openai/hosting.json` and `dist/server/index.js`. Runtime secrets belong in the hosting environment, never in source control. A pushed GitHub change does **not** automatically deploy to Sites: publish a saved Sites version from the exact tested commit. Configure a separate deployment integration if automatic deployments are desired, using narrowly scoped credentials and a non-production environment first. Back up the database and test migrations before changing live schema. `drizzle/` does not itself connect to Wisdom.

## Admin and telemetry

`/admin` uses `ADMIN_ACCESS_KEY`, a long random secret configured in the Sites runtime environment. It is separate from demo roles and is held in browser memory only; refreshing the page requires re-entering it. Rotate by replacing the secret in the runtime environment and redeploying. Never commit the secret. Monitor repeated denied requests at the hosting layer and add rate limiting and a proper identity provider before using real data.

The admin panel displays up to 200 recent API/MCP requests, status, elapsed time, demo account where available, selected page and approximate country. No IP addresses, query strings, request bodies, cookies, tokens, or raw exception messages are stored in the telemetry table. This is best-effort instrumentation, not comprehensive infrastructure logging; errors before the worker, edge/CDN failures and browser errors may be absent. Old records are not automatically deleted: establish and enforce an appropriate retention policy before production. The demo role identity is not proof of a real user's identity, and country can be absent or inaccurate. `demo_events` records synthetic business changes separately.

## Before real business data

The public site permits anyone to select any demo role, including owner; it must not be connected to real customer, employee, financial or inventory records in this state. Replace demo sign-in with a real identity provider, per-user authorization and server-side tenancy; secure MCP; remove bundled demo credentials; apply least privilege and protect sensitive logs; enforce retention, rate limits, backups, alerting and incident response. Design and validate a real Wisdom ERP integration and data contracts, reconciliation, scheduling, error handling and production data exports. Current dashboards, calculations, exports and integrations are demonstrations. There is no GitHub-to-Sites deployment automation included.

## Read-only integration preparation

See `docs/screen-and-data-readiness.md` for screen dependencies and `docs/wisdom-integration-discovery.md` for vendor discovery and reconciliation. Run the offline sample with `npm run validate-import -- stock examples/stock.csv examples/stock-mapping.json`. This checks a CSV locally; it does not ingest data into the site or contact the ERP. All schemas and mappings must be validated against the actual source.

## Adapting the application

Open `/admin` with the separate administrator key and use **Application settings** to change the brand name, workspace subtitle and selected screen labels. Changes apply to all visitors after refresh; restore defaults is available. This is presentation only: it does not alter access rights or calculations. Settings are stored in the Sites D1 database and survive deploys; include that table in database backups. Protect the admin key and rotate it in Sites runtime secrets if exposed. The demo role picker is not production authentication.

For developers: dashboard and navigation rendering live in `src/app.js`, styles in `src/style.css`, role permissions and synthetic data in `src/model.js`, demo users in `src/auth.js`, server-side module data in `src/modules.js`, settings validation/storage in `src/app-config.js`, and admin screens in `src/admin.html`/`src/admin-client.js`. Changes to business logic, permissions, page ordering, widgets, data sources or algorithms require code changes and review. Run `npm test` before saving a new Sites version. Do not treat hiding or renaming a screen as access control.

## Vercel and Neon testing deployment

The Vercel adapter is `api/index.js`; `vercel.json` routes traffic to it and `deployment/neon-adapter.mjs` maps the application's existing D1-style queries to Neon Postgres. `npm test` covers the original app and adapter translation. Connect a dedicated Neon database to this project as `DATABASE_URL`; set a new, strong `ADMIN_ACCESS_KEY` as a Vercel secret for Production and Preview. Do not commit either value. The first request creates the demo tables and indexes in that database; use a new, isolated database, not another application's database. It starts empty: the Sites D1 sessions, demo events, settings, and logs are not migrated automatically. An existing file-based Sites deployment and Neon are separate and do not sync.

Connect this repository to Vercel, set Node.js 24, and deploy the desired branch. Vercel Git integration deploys configured branches on pushes; use the Vercel dashboard to redeploy a commit manually, or run `vercel deploy` with Vercel CLI after authenticating. Production promotion, custom-domain changes and DNS cutover should happen only after checking login, pages, admin and persistence on the Vercel URL. Keep Sites active until the cutover is verified; record existing DNS and plan rollback. The database and Vercel billing plans must be reviewed before provisioning.

The previous Sites MCP endpoint relies on a Sites-injected identity header. It is intentionally disabled on Vercel (HTTP 503) until independently verified authentication and authorization are implemented; do not enable it merely by trusting a request header. Demo role selection remains publicly accessible and is unsuitable for real data. The administrator secret is separate from demo roles. Operational logs are best effort and require a retention policy. The build remains a synthetic demonstration, not a Wisdom ERP integration.
