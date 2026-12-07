/* Writes docs/API-CONTRACT.md from the routes the engine actually serves, so
   the document cannot drift from the code. Run it after adding a route:
   npm run docs:api */
import { writeFile } from "node:fs/promises";
import { allRoutes } from "../server/gateway.ts";
import { getCtx } from "../server/ctx.ts";

const routes = await allRoutes();
const byModule = new Map<string, Array<{ route: string; action?: string }>>();
for (const r of routes) {
  if (!byModule.has(r.module)) byModule.set(r.module, []);
  byModule.get(r.module)!.push({ route: r.route, action: r.action });
}

const reads = routes.filter((r) => r.route.startsWith("GET ")).length;
const writes = routes.length - reads;

let md = `# API contract

Every page reads through one gateway. There is no second way in.

\`\`\`
page → lib/sx/api.ts → /api/data/[...path] → server/gateway.ts → server/modules/<module>.ts
\`\`\`

The same modules are served without Next.js by \`server/standalone.ts\` on
\`/api/sx/*\`; \`npm run engine\` starts it. That is the proof the engine and the
dashboard are genuinely separable, not just arranged to look it.

**This file is generated.** Run \`npm run docs:api\` after changing a route.

- ${routes.length} routes across ${byModule.size} modules — ${reads} reads, ${writes} writes.
- Routes are exact. There are no path parameters: identifiers go in the query
  string (\`?part=...\`), so every route string is greppable.
- Every handler begins with \`u.need(req, "<permission>")\`. Permission is
  checked on the server, before any query runs. The browser is never trusted.
- Reads are scoped by \`u.locationScope()\` / \`u.customerScope()\` and then
  redacted by \`u.redact()\`, which strips cost, margin, stock value and
  provision for anyone without \`cost.view\`. The figures do not reach the
  browser at all — they are not hidden in CSS.
- A figure nobody can work out comes back \`null\` with a \`reason\`, never \`0\`.
  A whole panel that cannot be built comes back \`{ available: false, reason }\`.
- Writes carry an \`Idempotency-Key\`; a retry returns the first answer rather
  than making a second record. Every write is audited with who, their role,
  the target and the outcome — refusals included.

## Shape of an answer

\`\`\`jsonc
{
  "rows": [ /* ... */ ],
  "total": 1284,            // the full count, not the page's length
  "asOf": "2026-12-07",     // what the figures are current to
  "truncated": false
}
\`\`\`

Errors are plain: \`{ "error": "Choose a part first." }\` with 400, 403 or 404.
A 500 says \`"Something went wrong at our end. Try again."\` and nothing more —
the detail goes to the audit log.

## Routes

`;

for (const [name, list] of [...byModule.entries()].sort()) {
  const action = list.find((r) => r.action)?.action;
  md += `### ${name}${action ? ` — audit action \`${action}\`` : ""}\n\n`;
  for (const r of list.sort((a, b) => a.route.localeCompare(b.route))) {
    md += `- \`${r.route}\`\n`;
  }
  md += "\n";
}

await writeFile("docs/API-CONTRACT.md", md);
console.log(`docs/API-CONTRACT.md: ${routes.length} routes, ${byModule.size} modules`);
const ctx = await getCtx();
await ctx.store.close();
