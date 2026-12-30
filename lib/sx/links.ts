/**
 * §3.5 — query names are a contract between pages, declared once, here.
 * Server rows carry `link: { kind, ref, label, href }`; safeHref accepts
 * only same-site paths, so a row can never send someone off-site.
 */

export interface RowLink { kind: string; ref: string; label: string; href?: string }

const q = (params: Record<string, string | number | undefined | null>) => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
};

export const sxHref = {
  today: () => "/dashboard",
  priority: (p?: { list?: string }) => `/dashboard/priority${q(p ?? {})}`,
  tasks: (p?: { id?: string | number; tab?: string }) => `/dashboard/tasks${q(p ?? {})}`,
  help: (p?: { term?: string }) => `/dashboard/help${q(p ?? {})}`,

  stock: (p?: { sku?: string; tab?: string; branch?: string }) => `/dashboard/stock${q(p ?? {})}`,
  part: (partNo: string) => `/dashboard/parts/${encodeURIComponent(partNo)}`,
  parts: (p?: { group?: string; tab?: string; q?: string }) => `/dashboard/parts${q(p ?? {})}`,
  fitment: (p?: { make?: string; model?: string; year?: string | number; engine?: string; partNo?: string }) =>
    `/dashboard/fitment${q(p ?? {})}`,
  shipments: (p?: { ref?: string; tab?: string; stage?: string }) => `/dashboard/shipments${q(p ?? {})}`,
  pipeline: (p?: { tab?: string; depot?: string }) => `/dashboard/pipeline${q(p ?? {})}`,
  suppliers: (p?: { code?: string }) => `/dashboard/suppliers${q(p ?? {})}`,
  reorder: (p?: { supplier?: string; partNo?: string }) => `/dashboard/reorder${q(p ?? {})}`,
  fillRate: (p?: { tab?: string; partNo?: string; branch?: string }) => `/dashboard/fill-rate${q(p ?? {})}`,
  msl: (p?: { tab?: string; branch?: string }) => `/dashboard/msl${q(p ?? {})}`,
  ageing: (p?: { tab?: string; location?: string }) => `/dashboard/ageing${q(p ?? {})}`,
  replenishment: (p?: { tab?: string; partNo?: string }) => `/dashboard/replenishment${q(p ?? {})}`,
  transfers: (p?: { partNo?: string; tab?: string; id?: string | number }) => `/dashboard/transfers${q(p ?? {})}`,

  accounts: (p?: { code?: string }) => `/dashboard/accounts${q(p ?? {})}`,
  supplier: (code: string) => `/dashboard/suppliers/${encodeURIComponent(code)}`,
  salesman: (code: string) => `/dashboard/salesmen/${encodeURIComponent(code)}`,
  shipment: (ref: string) => `/dashboard/shipments/${encodeURIComponent(ref)}`,
  customers: (p?: { code?: string; tab?: string }) =>
    p?.code ? `/dashboard/customers/${encodeURIComponent(p.code)}${q({ tab: p.tab })}` : `/dashboard/accounts${q(p ?? {})}`,
  credit: (p?: { tab?: string; code?: string; over?: string; overdue?: string; show?: string }) =>
    `/dashboard/credit${q(p ?? {})}`,
  expected: (p?: { tab?: string; code?: string }) => `/dashboard/expected${q(p ?? {})}`,
  compare: (p?: { dimension?: string; a?: string; b?: string }) => `/dashboard/compare${q(p ?? {})}`,
  prices: (p?: { partNo?: string; tab?: string }) => `/dashboard/prices${q(p ?? {})}`,
  budgets: (p?: { tab?: string; month?: string }) => `/dashboard/budgets${q(p ?? {})}`,

  lostSales: (p?: { tab?: string; partNo?: string; branch?: string; reason?: string }) =>
    `/dashboard/lost-sales${q(p ?? {})}`,
  opportunities: (p?: { tab?: string }) => `/dashboard/opportunities${q(p ?? {})}`,
  returns: (p?: { tab?: string; code?: string; partNo?: string }) => `/dashboard/returns${q(p ?? {})}`,
  supplyChain: (p?: { region?: string }) => `/dashboard/supply-chain${q(p ?? {})}`,
  map: (p?: { view?: string; location?: string }) => `/dashboard/map${q(p ?? {})}`,
  trends: (p?: { metric?: string; by?: string; from?: string; to?: string }) => `/dashboard/trends${q(p ?? {})}`,
  sales: (p?: { tab?: string }) => `/dashboard/sales${q(p ?? {})}`,

  data: (p?: { tab?: string; id?: string | number }) => `/dashboard/data${q(p ?? {})}`,
  quality: (p?: { tab?: string; check?: string }) => `/dashboard/quality${q(p ?? {})}`,

  team: (p?: { tab?: string; id?: string | number }) => `/dashboard/team${q(p ?? {})}`,
  locations: (p?: { code?: string; tab?: string }) => `/dashboard/locations${q(p ?? {})}`,
  settings: (p?: { group?: string }) => `/dashboard/settings${q(p ?? {})}`,
  admin: (p?: { tab?: string }) => `/dashboard/admin${q(p ?? {})}`,
  security: (p?: { tab?: string }) => `/dashboard/security${q(p ?? {})}`,
  account: (p?: { tab?: string }) => `/dashboard/account${q(p ?? {})}`,
};

/** Same-site paths, or a query on the page already open ("?id=4"). Anything
 *  else returns undefined and the row is not a link. */
export function safeHref(
  link: Partial<RowLink> | string | null | undefined,
): string | undefined {
  if (!link) return undefined;
  const raw = typeof link === "string"
    ? link
    : link.href ?? (link.kind && link.ref ? hrefForKind(link as RowLink) : undefined);
  if (!raw) return undefined;
  if (!raw.startsWith("/") && !raw.startsWith("?")) return undefined;  // no scheme, no host, no protocol-relative
  if (raw.startsWith("//")) return undefined;
  if (raw.includes("\\")) return undefined;
  return raw;
}

function hrefForKind(link: RowLink): string | undefined {
  switch (link.kind) {
    case "part": return sxHref.part(link.ref);
    case "customer": return sxHref.customers({ code: link.ref });
    case "shipment": return sxHref.shipments({ ref: link.ref });
    case "task": return sxHref.tasks({ id: link.ref });
    case "location": return sxHref.locations({ code: link.ref });
    case "supplier": return sxHref.suppliers({ code: link.ref });
    case "transfer": return sxHref.transfers({ id: link.ref });
    case "import": return sxHref.data({ tab: "history", id: link.ref });
    case "lostsale": return sxHref.lostSales({ partNo: link.ref });
    default: return undefined;
  }
}
