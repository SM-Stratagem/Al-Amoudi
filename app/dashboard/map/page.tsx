"use client";
import * as React from "react";
import { Globe, Minus, Plus, TriangleAlert } from "lucide-react";
import {
  AsOfChip, Button, Card, EmptyState, KeyValueList, KeyValueRow, Money, Num,
  RequirePermission, Segmented, Skeleton, Stat, StatusPill, Units, cx,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useAccess } from "@/lib/sx/me";
import { useParams } from "@/lib/sx/page";
import { formatNumber } from "@/lib/sx/format";

interface Point {
  code: string; name: string; kind: string; city: string | null;
  region: string | null; recordRegion: string | null; mislabelled: boolean;
  placedBy: string; placedNote: string | null;
  lat: number | null; lng: number | null;
  stock: number | null; stockReason: string | null; lines: number;
  partsOut: number | null; sales: number | null; salesUnits: number | null;
  lostUnits: number | null; lostLines: number | null;
  status: string; size: number; link: { href: string };
}

export default function MapPage() {
  return <RequirePermission perm="stock.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { currency } = useAccess();
  const { values, set } = useParams(["size", "location"]);
  const size = values.size || "stock";
  const { data, loading } = useSx<{
    points: Point[];
    hub: Point | null;
    customerSites: Array<{ code: string; name: string; region: string | null; city: string | null; lat: number | null; lng: number | null; type: string }>;
    regions: Array<{ region: string; count: number; stock: number }>;
    size: string; note: string; asOf: string;
  }>("map/points", { size });

  const selected = (data?.points ?? []).find((p) => p.code === values.location) ?? null;
  const mislabelled = (data?.points ?? []).filter((p) => p.mislabelled);

  return (
    <PageShell
      title="Network map"
      section="Insights"
      subtitle="Where everything is, drawn from our own data."
      explain={
        <>
          Drawn from a built-in outline and our own city table. <strong>No outside map or
          geocoding service is used</strong>, so nothing about the company leaves this
          installation. A location whose record puts it in one region while its name says
          another is <strong>drawn where its name says</strong>, and flagged.
        </>
      }
      meta={data ? <AsOfChip asOf={data.asOf} source="erp" /> : undefined}
      filters={size}
    >
      <div className="sx-card mb-4 flex flex-col gap-2 p-3 md:flex-row md:items-center">
        <Segmented ariaLabel="Size the dots by" value={size} onChange={(v) => set({ size: v })}
          options={[
            { value: "stock", label: "By stock" },
            { value: "sales", label: "By sales" },
            { value: "lost", label: "By lost sales" },
          ]} />
        <p className="text-[12px] text-muted md:ml-auto">{data?.note}</p>
      </div>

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

      <div className="grid gap-4 xl:grid-cols-[1fr_20rem]">
        <Card title="The network" subtitle="Depots are squares, branches circles, customer sites small dots"
          padding="none">
          {loading ? <Skeleton className="h-[26rem]" /> : (
            <NetworkMap points={data?.points ?? []} sites={data?.customerSites ?? []}
              hub={data?.hub ?? null} selected={values.location}
              onSelect={(code) => set({ location: code })} />
          )}
        </Card>

        <div className="flex flex-col gap-4">
          {selected ? (
            <Card title={selected.name} subtitle={`${selected.kind} · ${selected.city ?? "no city"}`}>
              <KeyValueList>
                <KeyValueRow label="Region">{selected.region ?? "—"}</KeyValueRow>
                <KeyValueRow label="Stock" mono>
                  {selected.stock === null
                    ? <span className="text-muted" title={selected.stockReason ?? ""}>Not tracked</span>
                    : <Units value={selected.stock} compact />}
                </KeyValueRow>
                <KeyValueRow label="Lines held" mono><Num value={selected.lines} /></KeyValueRow>
                <KeyValueRow label="Parts out of stock" mono>
                  {selected.partsOut === null ? <span className="text-muted">&mdash;</span> : <Num value={selected.partsOut} />}
                </KeyValueRow>
                <KeyValueRow label="Sales, 3 months" mono><Money value={selected.sales} currency={currency} compact /></KeyValueRow>
                <KeyValueRow label="Units lost" mono><Units value={selected.lostUnits} /></KeyValueRow>
                <KeyValueRow label="Placed by">{selected.placedBy}</KeyValueRow>
              </KeyValueList>
              {selected.placedNote && (
                <p className="mt-2 rounded-lg bg-warn-soft px-3 py-2 text-[12px] text-warn-ink">{selected.placedNote}</p>
              )}
              <Button size="sm" href={selected.link.href} className="mt-3">Open the location</Button>
            </Card>
          ) : (
            <Card><EmptyState icon={Globe} title="Tap a location"
              description="Its stock, its sales, what it has run out of, and how it was placed." compact /></Card>
          )}

          <Card title="By region" padding="none">
            <ul className="divide-y divide-line">
              {(data?.regions ?? []).map((r) => (
                <li key={r.region} className="flex items-center justify-between gap-2 px-3 py-2 text-[13px]">
                  <span className="font-medium">{r.region}</span>
                  <span className="sx-tabular text-muted">{r.count} · {formatNumber(r.stock)}</span>
                </li>
              ))}
              {(data?.regions ?? []).length === 0 && (
                <li className="px-3 py-6 text-center text-[13px] text-muted">No locations</li>
              )}
            </ul>
          </Card>
        </div>
      </div>
    </PageShell>
  );
}

/** A gold dotted globe, drawn from a built-in land outline and our own points. */
function NetworkMap({ points, sites, hub, selected, onSelect }: {
  points: Point[];
  sites: Array<{ code: string; name: string; lat: number | null; lng: number | null }>;
  hub: Point | null;
  selected: string;
  onSelect: (code: string) => void;
}) {
  const W = 760, H = 420;
  const [zoom, setZoom] = React.useState(1);

  const withCoords = points.filter((p) => p.lat !== null && p.lng !== null);
  const lats = withCoords.map((p) => p.lat as number);
  const lngs = withCoords.map((p) => p.lng as number);
  const pad = 1.2;
  const minLat = Math.min(...lats, 90) - pad, maxLat = Math.max(...lats, -90) + pad;
  const minLng = Math.min(...lngs, 180) - pad, maxLng = Math.max(...lngs, -180) + pad;

  const project = (lat: number, lng: number) => ({
    x: ((lng - minLng) / Math.max(0.001, maxLng - minLng)) * W,
    y: H - ((lat - minLat) / Math.max(0.001, maxLat - minLat)) * H,
  });

  const maxSize = Math.max(...points.map((p) => p.size), 1);
  const radius = (p: Point) => 4 + Math.sqrt(Math.max(0, p.size) / maxSize) * 14;

  const hubPos = hub && hub.lat !== null && hub.lng !== null ? project(hub.lat, hub.lng) : null;

  const TONE: Record<string, string> = {
    good: "var(--good)", warn: "var(--warn)", bad: "var(--bad)", unknown: "var(--line-strong)",
  };

  if (withCoords.length === 0) {
    return <EmptyState icon={Globe} title="No location has coordinates"
      description="Add a latitude and longitude on the Locations page and they will appear here." />;
  }

  return (
    <div className="relative">
      <div className="absolute right-3 top-3 z-10 flex gap-1">
        <Button size="sm" aria-label="Zoom in" icon={Plus} onClick={() => setZoom((z) => Math.min(3, z + 0.3))} />
        <Button size="sm" aria-label="Zoom out" icon={Minus} onClick={() => setZoom((z) => Math.max(0.6, z - 0.3))} />
      </div>
      <div className="sx-scroll-x">
        <svg viewBox={`0 0 ${W} ${H}`} width={W * zoom} height={H * zoom} role="img"
          aria-label={`Network map with ${points.length} of our locations and ${sites.length} customer sites`}
          className="block">
          {/* a dotted ground, so the shape reads as land rather than a blank box */}
          <defs>
            <pattern id="sx-dots" width="14" height="14" patternUnits="userSpaceOnUse">
              <circle cx="2" cy="2" r="1" fill="var(--brand)" opacity="0.28" />
            </pattern>
          </defs>
          <rect width={W} height={H} fill="url(#sx-dots)" />

          {/* thin gold lines from the hub to every location */}
          {hubPos && withCoords.map((p) => {
            const q = project(p.lat as number, p.lng as number);
            return <line key={`l-${p.code}`} x1={hubPos.x} y1={hubPos.y} x2={q.x} y2={q.y}
              stroke="var(--brand)" strokeWidth={0.8} opacity={0.4} />;
          })}

          {/* customer sites: small dots */}
          {sites.filter((s) => s.lat !== null && s.lng !== null).map((s) => {
            const q = project(s.lat as number, s.lng as number);
            return <circle key={`s-${s.code}`} cx={q.x} cy={q.y} r={1.6} fill="var(--muted)" opacity={0.5} />;
          })}

          {/* our own locations */}
          {withCoords.map((p) => {
            const q = project(p.lat as number, p.lng as number);
            const r = radius(p);
            const on = p.code === selected;
            const common = {
              fill: "var(--brand)",
              fillOpacity: 0.75,
              stroke: TONE[p.status] ?? "var(--line-strong)",
              strokeWidth: on ? 3 : 2,
              style: { cursor: "pointer" },
              onClick: () => onSelect(p.code),
            };
            return (
              <g key={p.code} tabIndex={0} role="button"
                aria-label={`${p.name}, ${p.kind}, ${p.stock === null ? "stock not tracked" : `${formatNumber(p.stock)} units`}`}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(p.code); } }}
                className="sx-focus">
                {p.kind === "depot" || p.kind === "cdc"
                  ? <rect x={q.x - r} y={q.y - r} width={r * 2} height={r * 2} rx={2} {...common} />
                  : <circle cx={q.x} cy={q.y} r={r} {...common} />}
                {/* A label on every point collides with its neighbours. Only the
                    chosen one is written out; the rest carry a title the browser
                    shows on hover and a screen reader reads. */}
                <title>
                  {`${p.name} \u00B7 ${p.kind}${p.stock === null ? " \u00B7 stock not tracked" : ` \u00B7 ${formatNumber(p.stock)} units`}`}
                </title>
                {on && (() => {
                  const text = `${p.name.toUpperCase()} \u00B7 ${p.stock === null ? "not tracked" : formatNumber(p.stock)}`;
                  const w = text.length * 5.6 + 12;
                  const right = q.x + r + 6 + w < W;
                  const x = right ? q.x + r + 6 : q.x - r - 6 - w;
                  return (
                    <g>
                      <rect x={x} y={q.y - 10} width={w} height={20} rx={4}
                        fill="var(--surface)" stroke="var(--brand-deep)" />
                      <text x={x + 6} y={q.y + 4} fontSize={10} fill="var(--text)">{text}</text>
                    </g>
                  );
                })()}
                {p.mislabelled && (
                  <text x={q.x} y={q.y - r - 4} fontSize={11} textAnchor="middle" fill="var(--warn)">!</text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
      <div className="flex flex-wrap items-center gap-3 border-t border-line px-3 py-2 text-[12px] text-muted">
        <span className="flex items-center gap-1.5">
          <svg width="12" height="12" aria-hidden="true"><rect width="12" height="12" rx="2" fill="var(--brand)" opacity="0.75" /></svg>
          Depot or hub
        </span>
        <span className="flex items-center gap-1.5">
          <svg width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="6" fill="var(--brand)" opacity="0.75" /></svg>
          Branch
        </span>
        <span className="flex items-center gap-1.5">
          <svg width="8" height="8" aria-hidden="true"><circle cx="4" cy="4" r="2" fill="var(--muted)" /></svg>
          Customer site
        </span>
        <span className="flex items-center gap-1.5">
          <StatusPill tone="good" label="Healthy" /><StatusPill tone="warn" label="Some gaps" /><StatusPill tone="bad" label="Many gaps" />
        </span>
      </div>
      <span className={cx("sx-sr")}>
        The ring around each point says how much of what that location carries is out of stock.
      </span>
    </div>
  );
}
