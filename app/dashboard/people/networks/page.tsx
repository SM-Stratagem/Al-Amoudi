"use client";
import * as React from "react";
import { Crosshair, RefreshCw, Trash2, Wifi } from "lucide-react";
import {
  Button, Card, ConfirmDialog, EmptyState, KeyValueList, KeyValueRow, RequirePermission, SelectField, StatusPill, TextField,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { formatDateShort } from "@/lib/sx/format";

interface Net {
  id: number; address: string; label: string | null; family: string | null;
  addedBy: string | null; addedAt: number; lastMatchedAt: number | null;
}
interface Shop { code: string; name: string; company: string; kind: string; lat: number | null; lng: number | null; networks: Net[] }
interface Networks {
  you: { ip: string | null; family: string | null; network: string | null; problem: string | null; matches: string[] };
  rule: string; fence: number; v6Prefix: number; now: number; expiryDays: number; shops: Shop[]; emptyReason: string | null;
}

/** What the page is about to change, waiting for a yes. */
type Pending =
  | { kind: "add"; shop: Shop; replace?: Net }
  | { kind: "typed"; shop: Shop; address: string; label: string; done: () => void }
  | { kind: "remove"; shop: Shop; net: Net }
  | { kind: "position"; shop: Shop; lat: number; lng: number; accuracy: number };

const RULE: Record<string, string> = {
  network: "Only on a registered store network",
  network_or_gps: "On a store network, or inside the shop's geofence by phone location",
  flag: "Anywhere, with check-ins away from the store flagged for HR",
};

/** A network nobody has checked in from for this long may have changed its address. */
const STALE_DAYS = 14;
const DAY = 86_400_000;

function age(ms: number): string {
  const days = Math.floor(ms / DAY);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  return `${days} days ago`;
}

/** Browsers that expose it say whether the device is on mobile data. Unknown elsewhere. */
function onMobileData(): boolean {
  const c = (typeof navigator !== "undefined" ? (navigator as Navigator & { connection?: { type?: string } }).connection : undefined);
  return c?.type === "cellular";
}

export default function NetworksPage() {
  return <RequirePermission anyOf={["people.networks", "hr.manage", "settings.manage"]}><Inner /></RequirePermission>;
}

function Inner() {
  const { data, loading, error } = useSx<Networks>("people/networks");
  const [pending, setPending] = React.useState<Pending | null>(null);
  const [v6Prefix, setV6Prefix] = React.useState<string>("");
  const [cellular, setCellular] = React.useState(false);
  React.useEffect(() => { setCellular(onMobileData()); }, []);
  const prefix = v6Prefix || String(data?.v6Prefix ?? 64);
  const isV6 = data?.you.family === "IPv6";

  const confirm = async () => {
    if (!pending) return;
    let out: { message: string };
    if (pending.kind === "remove") {
      out = await sxSend<{ message: string }>("DELETE", "people/networks", { id: pending.net.id });
    } else if (pending.kind === "typed") {
      out = await sxSend<{ message: string }>("POST", "people/networks",
        { locationCode: pending.shop.code, address: pending.address, label: pending.label || undefined }, { idempotencyKey: true });
      pending.done();
    } else if (pending.kind === "position") {
      out = await sxSend<{ message: string }>("POST", "people/position",
        { locationCode: pending.shop.code, lat: pending.lat, lng: pending.lng, accuracy: pending.accuracy });
    } else {
      out = await sxSend<{ message: string }>("POST", "people/networks",
        { locationCode: pending.shop.code, v6Prefix: isV6 ? Number(prefix) : undefined, replaceId: pending.replace?.id },
        { idempotencyKey: true });
    }
    toast.success(out.message);
    mutateSx("people/networks");
  };

  const dialog = (() => {
    if (!pending) return null;
    if (pending.kind === "remove") return {
      title: `Remove ${pending.net.address}?`, tone: "danger" as const, confirmLabel: "Remove it",
      message: `Check-ins from that network will no longer count as at ${pending.shop.name}.`,
    };
    if (pending.kind === "typed") return {
      title: `Register ${pending.address} for ${pending.shop.name}?`, tone: "default" as const, confirmLabel: "Register it",
      message: "Check-ins from that address will count as being at the shop. Make sure it is the shop's own line, not a phone company's.",
    };
    if (pending.kind === "position") return {
      title: `Move ${pending.shop.name} to where you are?`, tone: "default" as const, confirmLabel: "Save the position",
      message: <>
        This device is at {pending.lat.toFixed(5)}, {pending.lng.toFixed(5)}, good to about {Math.round(pending.accuracy)} m.
        {pending.shop.lat !== null ? " The shop's old position is replaced." : ""} Only do this standing inside the shop.
      </>,
    };
    const net = data?.you.network ?? data?.you.ip ?? "";
    return {
      title: pending.replace ? `Replace ${pending.replace.address}?` : `Register this network for ${pending.shop.name}?`,
      tone: cellular ? "danger" as const : "default" as const,
      confirmLabel: pending.replace ? "Replace it" : cellular ? "Register it anyway" : "Register it",
      message: <>
        {cellular && (
          <span role="alert" className="mb-2 block rounded-lg bg-bad-soft px-3 py-2 font-semibold text-bad-ink">
            This device says it is on mobile data, not Wi-Fi. Registering a mobile network lets anyone on the same phone
            company check in. Join the shop&rsquo;s Wi-Fi first.
          </span>
        )}
        <span className="font-mono">{net}</span>{data?.you.family ? ` (${data.you.family})` : ""} will count as being at {pending.shop.name}
        {pending.replace ? `, in place of ${pending.replace.address}` : ""}. Only do this while this device is on the shop&rsquo;s own Wi-Fi.
      </>,
    };
  })();

  return (
    <PageShell
      title="Store networks"
      section="People"
      noInsights
      subtitle="Where check-ins count as being at the store."
      explain={
        <>
          A web page cannot read the name of the Wi-Fi a phone is on. What it can see is the
          internet address the shop&rsquo;s connection has, which is the same for every phone on the
          shop&rsquo;s Wi-Fi. Stand in the shop, join its Wi-Fi, open this page and press
          <strong> Use the network I&rsquo;m on now</strong>. On IPv6 the shop&rsquo;s whole block is
          registered (a /64 unless you choose wider), because each phone gets its own address in it. If the
          shop&rsquo;s address changes, use <strong>Replace</strong> on the old one. Setting the shop&rsquo;s
          position lets a phone&rsquo;s location count too, where the rule in Settings allows it.
        </>
      }
    >
      {error ? <Card><EmptyState title="We could not load the store networks" description={errorMessage(error)} /></Card> : (
        <>
          <Card className="mb-4" title="This device">
            <KeyValueList>
              <KeyValueRow label="Internet address" mono>
                {data ? (data.you.ip ? `${data.you.ip}${data.you.family ? ` (${data.you.family})` : ""}` : "Not visible here") : loading ? "…" : "—"}
              </KeyValueRow>
              {data?.you.network && data.you.network !== data.you.ip && (
                <KeyValueRow label="Network it would register" mono>{data.you.network}</KeyValueRow>
              )}
              <KeyValueRow label="Registered for">{data ? (data.you.matches.length ? data.you.matches.join(", ") : "No shop") : "…"}</KeyValueRow>
              <KeyValueRow label="Check-in rule">{data ? `${RULE[data.rule] ?? data.rule} (geofence ${data.fence} m)` : "…"}</KeyValueRow>
            </KeyValueList>
            {data?.you.problem && (
              <p role="status" className="mt-3 rounded-lg bg-warn-soft px-3 py-2 text-[13px] text-warn-ink">{data.you.problem}</p>
            )}
            {cellular && (
              <p role="alert" className="mt-3 rounded-lg bg-bad-soft px-3 py-2 text-[13px] font-semibold text-bad-ink">
                This device is on mobile data. Join the shop&rsquo;s Wi-Fi before registering its network.
              </p>
            )}
            {isV6 && (
              <div className="mt-3 max-w-xs">
                <SelectField label="IPv6 block to register" value={prefix} onChange={(e) => setV6Prefix(e.target.value)}
                  hint="A /64 is one shop's line. Choose wider only if the shop's provider moves it around inside a bigger block."
                  options={[{ value: "64", label: "/64 (one line)" }, { value: "56", label: "/56" }, { value: "48", label: "/48 (widest)" }]} />
              </div>
            )}
          </Card>
          {data && data.shops.length === 0 && (
            <Card><EmptyState title="No shops here yet" description={data.emptyReason ?? "No shops you look after are set up yet."} /></Card>
          )}
          <div className="grid gap-4 xl:grid-cols-2">
            {data?.shops.map((s) => (
              <ShopCard key={s.code} shop={s} data={data} onAsk={setPending} />
            ))}
          </div>
        </>
      )}
      {dialog && (
        <ConfirmDialog open={!!pending} onClose={() => setPending(null)} onConfirm={confirm} tone={dialog.tone}
          title={dialog.title} message={dialog.message} confirmLabel={dialog.confirmLabel} />
      )}
    </PageShell>
  );
}

function ShopCard({ shop, data, onAsk }: { shop: Shop; data: Networks; onAsk: (p: Pending) => void }) {
  const [address, setAddress] = React.useState("");
  const [label, setLabel] = React.useState("");
  const [busy, setBusy] = React.useState<string | null>(null);
  const you = data.you;
  const canUseMine = !!you.network && !you.problem;
  const mineHere = you.matches.includes(shop.code);

  const addTyped = () => onAsk({ kind: "typed", shop, address: address.trim(), label: label.trim(), done: () => { setAddress(""); setLabel(""); } });
  const here = () => {
    if (!navigator.geolocation) { toast.error("This browser cannot tell where it is."); return; }
    setBusy("pos");
    navigator.geolocation.getCurrentPosition((p) => {
      setBusy(null);
      onAsk({ kind: "position", shop, lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy });
    }, (err) => {
      setBusy(null);
      toast.error(err.code === err.PERMISSION_DENIED
        ? "Location is switched off for this site. Allow it in the browser's settings and try again."
        : "This device could not find where it is just now. Try again near a window.");
    }, { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 });
  };

  return (
    <Card title={shop.name} subtitle={`${shop.company} · ${shop.code}`}
      meta={shop.networks.length ? <StatusPill tone="good" label={`${shop.networks.length} network${shop.networks.length === 1 ? "" : "s"}`} /> : <StatusPill tone="warn" label="No network yet" />}>
      {shop.networks.length === 0 && (
        <p className="mb-3 text-[13px] text-muted">No Wi-Fi is registered, so nobody can check in here by network yet.</p>
      )}
      {shop.networks.length > 0 && (
        <ul className="mb-3 divide-y divide-line rounded-lg border border-line text-[13px]">
          {shop.networks.map((n) => {
            const since = n.lastMatchedAt ?? n.addedAt;
            const stale = data.now - since > STALE_DAYS * DAY;
            return (
              <li key={n.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <span className="min-w-0">
                  <span className="font-mono">{n.address}</span>{n.family ? ` · ${n.family}` : ""}{n.label ? ` · ${n.label}` : ""}
                  <span className="block text-[12px] text-muted">
                    Added {formatDateShort(n.addedAt)}{n.addedBy ? ` by ${n.addedBy}` : ""} &middot;{" "}
                    {n.lastMatchedAt ? `last check-in ${age(data.now - n.lastMatchedAt)}` : "no check-ins yet"}
                  </span>
                  {stale && (
                    <span className="block text-[12px] font-semibold text-warn-ink">
                      No check-in from it for {Math.floor((data.now - since) / DAY)} days. The shop&rsquo;s address may have changed.
                      {data.expiryDays > 0 && ` It is removed on ${formatDateShort(since + data.expiryDays * DAY)} unless somebody checks in from it first.`}
                    </span>
                  )}
                </span>
                <span className="flex gap-1">
                  {canUseMine && !mineHere && (
                    <Button size="sm" icon={RefreshCw} onClick={() => onAsk({ kind: "add", shop, replace: n })}>Replace</Button>
                  )}
                  <Button size="sm" variant="ghost" icon={Trash2} aria-label={`Remove ${n.address}`}
                    onClick={() => onAsk({ kind: "remove", shop, net: n })} />
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" icon={Wifi} disabled={!canUseMine || mineHere} onClick={() => onAsk({ kind: "add", shop })}>
          {mineHere ? "The network I'm on is registered here" : "Use the network I'm on now"}
        </Button>
        <Button icon={Crosshair} loading={busy === "pos"} onClick={here}>
          {shop.lat !== null ? "Move the shop to where I am" : "Set the shop to where I am"}
        </Button>
      </div>
      <p className="mt-2 text-[12px] text-muted">
        {shop.lat !== null && shop.lng !== null ? `Position ${shop.lat.toFixed(5)}, ${shop.lng.toFixed(5)}.` : "No position set, so a phone's location cannot count here."}
      </p>
      <details className="mt-3 text-[13px]">
        <summary className="cursor-pointer text-brand-deep">Type an address instead</summary>
        <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <TextField label="Address or range" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="94.200.12.34 or 2001:db8:1:2::/64" />
          <TextField label="Label" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Shop Wi-Fi" />
          <Button disabled={!address.trim()} onClick={addTyped}>Add</Button>
        </div>
      </details>
    </Card>
  );
}
