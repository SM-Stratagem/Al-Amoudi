"use client";
import * as React from "react";
import { Globe, MapPin, Minus, Plus, TriangleAlert, Users } from "lucide-react";
import {
  ErrorState, AsOfChip, Button, Card, DataTable, EmptyState, KeyValueList, KeyValueRow, Money, Num, RequirePermission, Segmented, Skeleton, StatusPill, Units, cx, type Column,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { useParams } from "@/lib/sx/page";
import { formatNumber } from "@/lib/sx/format";

/* The coastline is typed in here on purpose. Reaching a tile server would
   tell somebody else where every one of our shops is, and the whole point of
   this screen is that nothing about the group leaves the installation.
   Longitude, latitude — the Gulf coast from Dubai Marina up past Umm Al
   Quwain, simplified to the shape a person recognises. */
const COAST: Array<[number, number]> = [
  [54.98, 24.95], [55.07, 25.02], [55.135, 25.077], [55.19, 25.155], [55.22, 25.19],
  [55.265, 25.235], [55.305, 25.266], [55.329, 25.283], [55.345, 25.296],
  [55.362, 25.313], [55.375, 25.331], [55.386, 25.352], [55.404, 25.372],
  [55.424, 25.392], [55.441, 25.411], [55.468, 25.432], [55.492, 25.452],
  [55.526, 25.497], [55.553, 25.531], [55.578, 25.560], [55.612, 25.596],
  [55.660, 25.640], [55.72, 25.70],
];

/* Named places, so the shape has something to hang on. Nothing is drawn from
   them but a label — they are not a gazetteer and are not used to place
   anything. */
const PLACES: Array<{ name: string; lat: number; lng: number }> = [
  { name: "Dubai", lat: 25.2048, lng: 55.2708 },
  { name: "Sharjah", lat: 25.3463, lng: 55.4209 },
  { name: "Ajman", lat: 25.4052, lng: 55.5136 },
  { name: "Umm Al Quwain", lat: 25.5647, lng: 55.5532 },
];

interface Point {
  code: string; name: string; kind: string; kindLabel?: string; city: string | null;
  companyCode: string; companyName: string; brand: string | null;
  suppliedBy: string | null; openedOn: string | null;
  region: string | null; recordRegion: string | null; mislabelled: boolean;
  placedBy: string; placedNote: string | null;
  lat: number | null; lng: number | null;
  stock: number | null; stockReason: string | null; lines: number;
  partsOut: number | null; emptyShare: number | null;
  sales: number | null; salesUnits: number | null;
  lostUnits: number | null; lostLines: number | null;
  people: number; salesmen: number; salesPerHead: number | null;
  status: string; size: number; link: { href: string };
}

interface Site { code: string; name: string; lat: number | null; lng: number | null; type: string; tier: string | null; status: string }

interface MapData {
  points: Point[];
  supplyLinks: Array<{ from: string; to: string }>;
  distances: Array<{ from: string; to: string; fromName: string; toName: string; km: number }>;
  customerSites: Site[];
  companies: Array<{ code: string; name: string; brand: string | null; count: number }>;
  areas: Array<{ area: string; count: number; stock: number | null; sales: number | null; people: number }>;
  size: string; note: string; asOf: string;
}

export default function MapPage() {
  return <RequirePermission perm="stock.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { currency } = useAccess();
  const { values, set } = useParams(["size", "location", "only"]);
  const size = values.size || "stock";
  const only = values.only || "";
  const [showCustomers, setShowCustomers] = React.useState(true);
  const { data, loading, error, refresh } = useSx<MapData>("map/points", { size });

  const all = data?.points ?? [];
  const points = only ? all.filter((p) => p.companyCode === only) : all;
  const selected = all.find((p) => p.code === values.location) ?? null;
  const mislabelled = all.filter((p) => p.mislabelled);

  /* Distances from whatever is selected — the question a transfer asks. */
  const near = selected
    ? (data?.distances ?? [])
        .filter((d) => d.from === selected.code || d.to === selected.code)
        .map((d) => ({
          code: d.from === selected.code ? d.to : d.from,
          name: d.from === selected.code ? d.toName : d.fromName,
          km: d.km,
        }))
        .sort((a, b) => a.km - b.km)
    : [];

  const areaColumns: Column<MapData["areas"][number]>[] = [
    { key: "area", header: "Area", priority: 1, render: (r) => <span className="font-medium">{r.area}</span> },
    { key: "count", header: "Shops", priority: 2, numeric: true, render: (r) => <Num value={r.count} /> },
    { key: "sales", header: "Sales, 3 months", priority: 1, numeric: true, render: (r) => <Money value={r.sales} currency={currency} compact /> },
    { key: "stock", header: "Units held", priority: 3, numeric: true, render: (r) => <Num value={r.stock} /> },
    { key: "people", header: "People", priority: 3, numeric: true, render: (r) => <Num value={r.people} /> },
  ];

  return (
    <PageShell
      title="Network map"
      section="Insights"
      subtitle="Where everything is, what it is worth, and how far apart it all sits."
      explain={
        <>
          <p>
            Drawn from a built-in coastline and our own coordinates. <strong>No outside map
            or geocoding service is used</strong>, so no address leaves this installation —
            no tile request, no lookup, nothing.
          </p>
          <p className="mt-2">
            Each shop is drawn in its company&rsquo;s colour; the ring around it says how much
            of what it carries is out of stock. Thin lines run from a shop to the branch it
            supplies. Where shops sit too close to draw apart, the dot is nudged and a hair
            line points back to the true spot. Distances are straight-line kilometres, not
            driving time.
          </p>
        </>
      }
      meta={data ? <AsOfChip asOf={data.asOf} source="erp" /> : undefined}
      filters={`${size}|${only}`}
    >
      <div className="sx-card mb-4 flex flex-col gap-3 p-3 lg:flex-row lg:items-center">
        <Segmented ariaLabel="Size the dots by" value={size} onChange={(v) => set({ size: v })}
          options={[
            { value: "stock", label: "Stock" },
            { value: "sales", label: "Sales" },
            { value: "lost", label: "Lost sales" },
            { value: "people", label: "People" },
          ]} />
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" onClick={() => set({ only: "" })}
            className={cx("sx-focus sx-chip min-h-[32px]", only === "" ? "bg-brand text-on-brand" : "bg-cream text-ink")}>
            All companies
          </button>
          {(data?.companies ?? []).map((c) => (
            <button key={c.code} type="button" onClick={() => set({ only: only === c.code ? "" : c.code })}
              className={cx("sx-focus sx-chip min-h-[32px]", only === c.code ? "bg-brand text-on-brand" : "bg-cream text-ink")}>
              <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full border border-line"
                style={c.brand ? { background: c.brand } : undefined} />
              {c.name}
              <span className="opacity-70">{c.count}</span>
            </button>
          ))}
        </div>
        <label className="flex items-center gap-2 text-[12.5px] text-muted lg:ml-auto">
          <input type="checkbox" checked={showCustomers} onChange={(e) => setShowCustomers(e.target.checked)}
            className="sx-focus h-4 w-4 rounded border-line" />
          Show customer sites
        </label>
      </div>

      {error && !data && <Card className="mb-4"><ErrorState message={error} onRetry={refresh} /></Card>}

      {mislabelled.length > 0 && (
        <Card className="mb-4" title="Locations whose region does not match their name">
          <ul className="flex flex-col gap-1.5 text-[13px]">
            {mislabelled.map((p) => (
              <li key={p.code} className="flex items-start gap-2">
                <TriangleAlert size={14} strokeWidth={2} aria-hidden="true" className="mt-0.5 shrink-0 text-warn" />
                <span>{p.placedNote}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <div className="grid gap-4 xl:grid-cols-[1fr_21rem]">
        <Card title="The network"
          subtitle="Shops are squares, branches circles, customer sites small dots"
          padding="none">
          {loading && points.length === 0 ? <Skeleton className="h-[28rem]" /> : (
            <NetworkMap
              points={points}
              sites={showCustomers ? (data?.customerSites ?? []) : []}
              links={data?.supplyLinks ?? []}
              selected={values.location}
              onSelect={(code) => set({ location: code })}
            />
          )}
        </Card>

        <div className="flex flex-col gap-4">
          {selected ? (
            <Card title={selected.name}
              subtitle={`${selected.companyName} · ${selected.kindLabel ?? selected.kind} · ${selected.city ?? "no area"}`}>
              <KeyValueList>
                <KeyValueRow label="Emirate">{selected.region ?? "—"}</KeyValueRow>
                <KeyValueRow label="Stock" mono>
                  {selected.stock === null
                    ? <span className="text-muted">{selected.stockReason ?? "Not known"}</span>
                    : <Units value={selected.stock} compact />}
                </KeyValueRow>
                <KeyValueRow label="Lines held" mono><Num value={selected.lines} /></KeyValueRow>
                <KeyValueRow label="Out of stock" mono>
                  {selected.partsOut === null ? <span className="text-muted">&mdash;</span>
                    : <>{formatNumber(selected.partsOut)}{selected.emptyShare !== null && <span className="ml-1 text-muted">({selected.emptyShare}%)</span>}</>}
                </KeyValueRow>
                <KeyValueRow label="Sales, 3 months" mono><Money value={selected.sales} currency={currency} compact /></KeyValueRow>
                <KeyValueRow label="Units lost" mono><Units value={selected.lostUnits} /></KeyValueRow>
                <KeyValueRow label="People" mono>
                  {selected.people}{selected.salesmen > 0 && <span className="ml-1 text-muted">· {selected.salesmen} selling</span>}
                </KeyValueRow>
                <KeyValueRow label="Sales per head" mono><Money value={selected.salesPerHead} currency={currency} compact /></KeyValueRow>
                <KeyValueRow label="Supplied by">
                  {selected.suppliedBy
                    ? (all.find((p) => p.code === selected.suppliedBy)?.name ?? selected.suppliedBy)
                    : "Stocks itself"}
                </KeyValueRow>
                <KeyValueRow label="Opened">{selected.openedOn ?? "—"}</KeyValueRow>
              </KeyValueList>
              {selected.placedNote && (
                <p className="mt-2 rounded-lg bg-warn-soft px-3 py-2 text-[12px] text-warn-ink">{selected.placedNote}</p>
              )}
              <Button size="sm" href={selected.link.href} className="mt-3">Open the location</Button>
            </Card>
          ) : (
            <Card><EmptyState icon={MapPin} title="Tap a shop"
              description="Its stock, its sales, what it has run out of, who works there and how far it is from the others." compact /></Card>
          )}

          {selected && near.length > 0 && (
            <Card title="How far from here" subtitle="Straight line, not driving time" padding="none">
              <ul className="divide-y divide-line">
                {near.map((d) => (
                  <li key={d.code} className="flex items-center justify-between gap-2 px-3 py-2 text-[13px]">
                    <button type="button" onClick={() => set({ location: d.code })}
                      className="sx-focus min-w-0 truncate rounded text-left hover:underline">{d.name}</button>
                    <span className="sx-tabular shrink-0 text-muted">{d.km} km</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card title="Where the trade sits" subtitle="Our shops, grouped by the area they are in" padding="none">
            <ul className="divide-y divide-line">
              {(data?.areas ?? []).map((r) => (
                <li key={r.area} className="flex items-center justify-between gap-2 px-3 py-2 text-[13px]">
                  <span className="min-w-0 truncate font-medium">{r.area}</span>
                  <span className="sx-tabular shrink-0 text-muted">
                    {r.count} {r.count === 1 ? "store" : "stores"} · {r.stock === null ? "stock not known" : `${formatNumber(r.stock)} units`}
                  </span>
                </li>
              ))}
              {(data?.areas ?? []).length === 0 && (
                <li className="px-3 py-6 text-center text-[13px] text-muted">No stores</li>
              )}
            </ul>
          </Card>
        </div>
      </div>

      <Card className="mt-4" title="Every area, side by side">
        <DataTable
          caption="Our shops grouped by area"
          columns={areaColumns}
          rows={data?.areas ?? []}
          rowKey={(r) => r.area}
          loading={loading}
          empty={{ title: "No areas", description: "No location carries an area yet." }}
          pageSize={10}
        />
      </Card>

      <p className="mt-3 text-[12px] text-muted">{data?.note}</p>
    </PageShell>
  );
}

/* ====================================================== the map itself */

function NetworkMap({ points, sites, links, selected, onSelect }: {
  points: Point[];
  sites: Site[];
  links: Array<{ from: string; to: string }>;
  selected: string;
  onSelect: (code: string) => void;
}) {
  const W = 820, H = 470;
  const [zoom, setZoom] = React.useState(1);

  const withCoords = points.filter((p) => p.lat !== null && p.lng !== null);
  if (withCoords.length === 0) {
    return <EmptyState icon={Globe} title="No shop has coordinates"
      description="Add a latitude and longitude on the Locations page and they will appear here." />;
  }

  /* Fit to our own shops, then open the window out so the coast and the
     neighbouring emirates are in frame. Six shops a few kilometres apart,
     fitted tightly, would fill the screen with nothing. */
  const lats = withCoords.map((p) => p.lat as number);
  const lngs = withCoords.map((p) => p.lng as number);
  const cLat = (Math.min(...lats) + Math.max(...lats)) / 2;
  const cLng = (Math.min(...lngs) + Math.max(...lngs)) / 2;
  const spanLat = Math.max(Math.max(...lats) - Math.min(...lats), 0.10) * 1.9;
  const spanLng = Math.max(Math.max(...lngs) - Math.min(...lngs), 0.18) * 1.45;
  /* keep the aspect honest: one degree of longitude here is ~0.9 of a
     degree of latitude on the ground, and a squashed coast looks wrong */
  const aspect = W / H;
  const lngSpan = Math.max(spanLng, spanLat * aspect * 0.9);
  const latSpan = lngSpan / (aspect * 0.9);

  const minLat = cLat - latSpan / 2, maxLat = cLat + latSpan / 2;
  const minLng = cLng - lngSpan / 2, maxLng = cLng + lngSpan / 2;

  const project = (lat: number, lng: number) => ({
    x: ((lng - minLng) / (maxLng - minLng)) * W,
    y: H - ((lat - minLat) / (maxLat - minLat)) * H,
  });

  /* Our shops sit a few kilometres apart, so a dot that grows much past
     this turns a cluster into one blob. Zoom is there for a closer look. */
  const maxSize = Math.max(...points.map((p) => p.size), 1);
  const radius = (p: Point) => 5 + Math.sqrt(Math.max(0, p.size) / maxSize) * 11;

  /* Four of our shops sit inside four kilometres of each other, so at any
     zoom that shows the coast they land on top of one another. Nudge the
     overlaps apart and draw a hair line back to the true point: the map
     stays readable and nobody is told the wrong thing about where a shop
     is. */
  const laid = withCoords.map((p) => {
    const at = project(p.lat as number, p.lng as number);
    return { p, trueX: at.x, trueY: at.y, x: at.x, y: at.y, r: radius(p) };
  });
  for (let pass = 0; pass < 80; pass++) {
    let moved = false;
    for (let i = 0; i < laid.length; i++) {
      for (let j = i + 1; j < laid.length; j++) {
        const a = laid[i], b = laid[j];
        const dx = b.x - a.x, dy = b.y - a.y;
        const d = Math.hypot(dx, dy) || 0.01;
        const want = a.r + b.r + 3;
        if (d >= want) continue;
        const push = (want - d) / 2;
        const ux = dx / d, uy = dy / d;
        a.x -= ux * push; a.y -= uy * push;
        b.x += ux * push; b.y += uy * push;
        moved = true;
      }
    }
    if (!moved) break;
  }
  const posOf = new Map(laid.map((l) => [l.p.code, l]));

  const coastPts = COAST.map(([lng, lat]) => project(lat, lng));
  /* The sea is everything on the seaward side of that line, and the coast
     here runs south-west to north-east, so seaward is up and to the left.
     Closing the polygon round the bottom-left corner instead would put
     inland Dubai in the water. */
  const seaPath = `M ${coastPts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" L ")}`
    + ` L ${(W * 2).toFixed(0)},${(-H).toFixed(0)} L ${(-W).toFixed(0)},${(-H).toFixed(0)} Z`;

  const TONE: Record<string, string> = {
    good: "var(--good)", warn: "var(--warn)", bad: "var(--bad)", unknown: "var(--line-strong)",
  };

  /* a scale bar: pick a round number of kilometres that fits comfortably */
  const kmPerDegLng = 111.32 * Math.cos((cLat * Math.PI) / 180);
  const pxPerKm = (W / (maxLng - minLng)) / kmPerDegLng;
  const barKm = [1, 2, 5, 10, 20, 50].find((k) => k * pxPerKm > 90) ?? 50;

  return (
    <div className="relative">
      <div className="absolute right-3 top-3 z-10 flex gap-1">
        <Button size="sm" aria-label="Zoom in" icon={Plus} onClick={() => setZoom((z) => Math.min(3, z + 0.3))} />
        <Button size="sm" aria-label="Zoom out" icon={Minus} onClick={() => setZoom((z) => Math.max(0.6, z - 0.3))} />
      </div>
      <div className="sx-scroll-x">
        <svg viewBox={`0 0 ${W} ${H}`} width={W * zoom} height={H * zoom} role="img"
          aria-label={`Network map with ${points.length} of our shops and ${sites.length} customer sites`}
          className="block">
          <defs>
            <pattern id="sx-land" width="13" height="13" patternUnits="userSpaceOnUse">
              <circle cx="2" cy="2" r="1" fill="var(--brand)" opacity="0.26" />
            </pattern>
            <pattern id="sx-sea" width="9" height="9" patternUnits="userSpaceOnUse">
              <path d="M0 8 Q 2.25 6, 4.5 8 T 9 8" stroke="var(--info)" strokeWidth="0.7" fill="none" opacity="0.35" />
            </pattern>
          </defs>

          {/* land first, then the sea laid over the seaward side of the coast */}
          <rect width={W} height={H} fill="url(#sx-land)" />
          <path d={seaPath} fill="var(--surface)" />
          <path d={seaPath} fill="url(#sx-sea)" />
          <polyline points={coastPts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}
            fill="none" stroke="var(--info)" strokeWidth={1.4} opacity={0.75} />

          {/* the emirates, named once */}
          {PLACES.map((pl) => {
            const q = project(pl.lat, pl.lng);
            if (q.x < 10 || q.x > W - 10 || q.y < 14 || q.y > H - 8) return null;
            return (
              <text key={pl.name} x={q.x} y={q.y} fontSize={11.5} textAnchor="middle"
                fill="var(--muted)" opacity={0.8} letterSpacing="0.6">
                {pl.name.toUpperCase()}
              </text>
            );
          })}

          {/* who supplies whom */}
          {links.map((l) => {
            const p = posOf.get(l.from), q = posOf.get(l.to);
            if (!p || !q) return null;
            const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2 - Math.abs(q.x - p.x) * 0.16;
            return (
              <path key={`${l.from}-${l.to}`} d={`M ${p.x} ${p.y} Q ${mx} ${my} ${q.x} ${q.y}`}
                fill="none" stroke="var(--brand-deep)" strokeWidth={1.2} strokeDasharray="4 3" opacity={0.55} />
            );
          })}

          {/* customer sites */}
          {sites.filter((s) => s.lat !== null && s.lng !== null).map((s) => {
            const q = project(s.lat as number, s.lng as number);
            return <circle key={s.code} cx={q.x} cy={q.y} r={s.type === "fleet" ? 2.6 : 1.8}
              fill={s.status === "at_risk" || s.status === "dormant" ? "var(--warn)" : "var(--muted)"}
              opacity={0.55}><title>{`${s.name} · ${s.type}`}</title></circle>;
          })}

          {/* our own shops */}
          {laid.map((spot) => {
            const p = spot.p;
            const q = { x: spot.x, y: spot.y };
            const r = spot.r;
            const nudged = Math.hypot(spot.x - spot.trueX, spot.y - spot.trueY) > 2;
            const on = p.code === selected;
            const common = {
              fill: p.brand ?? "var(--brand)",
              fillOpacity: 0.82,
              stroke: TONE[p.status] ?? "var(--line-strong)",
              strokeWidth: on ? 3.5 : 2,
              style: { cursor: "pointer" },
              onClick: () => onSelect(p.code),
            };
            return (
              <g key={p.code} tabIndex={0} role="button"
                aria-label={`${p.name}, ${p.companyName}, ${p.kindLabel ?? p.kind}, ${p.stock === null ? "stock not known" : `${formatNumber(p.stock)} units`}`}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(p.code); } }}
                className="sx-focus">
                {nudged && (
                  <>
                    <line x1={spot.trueX} y1={spot.trueY} x2={q.x} y2={q.y}
                      stroke="var(--line-strong)" strokeWidth={0.8} opacity={0.7} />
                    <circle cx={spot.trueX} cy={spot.trueY} r={1.6} fill="var(--line-strong)" />
                  </>
                )}
                {on && <circle cx={q.x} cy={q.y} r={r + 7} fill="none" stroke="var(--brand-deep)" strokeWidth={1} opacity={0.6} />}
                {p.kind === "store"
                  ? <rect x={q.x - r} y={q.y - r} width={r * 2} height={r * 2} rx={3} {...common} />
                  : <circle cx={q.x} cy={q.y} r={r} {...common} />}
                <title>
                  {`${p.name} · ${p.companyName} · ${p.kindLabel ?? p.kind}${p.stock === null ? " · stock not known" : ` · ${formatNumber(p.stock)} units`}`}
                </title>
                {on && (() => {
                  const text = `${p.name.toUpperCase()} · ${p.stock === null ? "not tracked" : formatNumber(p.stock)}`;
                  const w = text.length * 5.6 + 14;
                  const right = q.x + r + 8 + w < W;
                  const x = right ? q.x + r + 8 : q.x - r - 8 - w;
                  return (
                    <g>
                      <rect x={x} y={q.y - 11} width={w} height={22} rx={5}
                        fill="var(--surface)" stroke="var(--brand-deep)" />
                      <text x={x + 7} y={q.y + 4} fontSize={10.5} fill="var(--text)">{text}</text>
                    </g>
                  );
                })()}
                {p.mislabelled && (
                  <text x={q.x} y={q.y - r - 4} fontSize={11} textAnchor="middle" fill="var(--warn)">!</text>
                )}
              </g>
            );
          })}

          {/* scale bar and north */}
          <g transform={`translate(16 ${H - 22})`}>
            <line x1={0} y1={0} x2={barKm * pxPerKm} y2={0} stroke="var(--text)" strokeWidth={1.6} />
            <line x1={0} y1={-4} x2={0} y2={4} stroke="var(--text)" strokeWidth={1.6} />
            <line x1={barKm * pxPerKm} y1={-4} x2={barKm * pxPerKm} y2={4} stroke="var(--text)" strokeWidth={1.6} />
            <text x={0} y={-8} fontSize={10.5} fill="var(--muted)">{barKm} km</text>
          </g>
          <g transform={`translate(${W - 26} ${H - 40})`}>
            <path d="M 0 -14 L 5 6 L 0 2 L -5 6 Z" fill="var(--brand-deep)" />
            <text x={0} y={18} fontSize={9.5} textAnchor="middle" fill="var(--muted)">N</text>
          </g>
        </svg>
      </div>

      <div className="flex flex-wrap items-center gap-3 border-t border-line px-3 py-2 text-[12px] text-muted">
        <span className="flex items-center gap-1.5">
          <svg width="12" height="12" aria-hidden="true"><rect width="12" height="12" rx="2" fill="var(--brand)" opacity="0.82" /></svg>
          Shop
        </span>
        <span className="flex items-center gap-1.5">
          <svg width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="6" fill="var(--brand)" opacity="0.82" /></svg>
          Branch
        </span>
        <span className="flex items-center gap-1.5">
          <svg width="8" height="8" aria-hidden="true"><circle cx="4" cy="4" r="2" fill="var(--muted)" /></svg>
          Customer site
        </span>
        <span className="flex items-center gap-1.5">
          <svg width="22" height="8" aria-hidden="true"><line x1="0" y1="4" x2="22" y2="4" stroke="var(--brand-deep)" strokeWidth="1.2" strokeDasharray="4 3" /></svg>
          Supplies
        </span>
        <span className="flex items-center gap-1.5">
          <StatusPill tone="good" label="Healthy" /><StatusPill tone="warn" label="Some gaps" /><StatusPill tone="bad" label="Many gaps" />
        </span>
        <span className="ml-auto flex items-center gap-1.5">
          <Users size={12} strokeWidth={2} aria-hidden="true" />
          {points.length} shop{points.length === 1 ? "" : "s"} drawn
        </span>
      </div>
      <span className="sx-sr">
        Each shop is filled in its company&rsquo;s colour. The ring around it says how much of
        what that shop carries is out of stock.
      </span>
    </div>
  );
}
