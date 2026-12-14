"use client";
import * as React from "react";
import { Crosshair, Trash2, Wifi } from "lucide-react";
import {
  Button, Card, ConfirmDialog, EmptyState, KeyValueList, KeyValueRow, RequirePermission, StatusPill, TextField,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { formatDateShort } from "@/lib/sx/format";

interface Net { id: number; address: string; label: string | null; addedBy: string | null; addedAt: number; lastMatchedAt: number | null }
interface Shop { code: string; name: string; company: string; kind: string; lat: number | null; lng: number | null; networks: Net[] }
interface Networks { you: { ip: string | null; matches: string[] }; rule: string; fence: number; shops: Shop[] }

const RULE: Record<string, string> = {
  network: "Only on a registered store network",
  network_or_gps: "On a store network, or inside the shop's geofence by phone location",
  flag: "Anywhere, with check-ins away from the store flagged for HR",
};

export default function NetworksPage() {
  return <RequirePermission anyOf={["hr.manage", "settings.manage"]}><Inner /></RequirePermission>;
}

function Inner() {
  const { data, loading } = useSx<Networks>("people/networks");
  const [removing, setRemoving] = React.useState<{ shop: Shop; net: Net } | null>(null);
  const remove = async () => {
    if (!removing) return;
    try {
      const out = await sxSend<{ message: string }>("DELETE", "people/networks", { id: removing.net.id });
      toast.success(out.message);
      mutateSx("people/networks");
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setRemoving(null); }
  };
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
          <strong> Use this device&rsquo;s network</strong>. If the shop&rsquo;s internet address changes
          (some home-style connections do), register it again. Setting the shop&rsquo;s position lets a
          phone&rsquo;s location count too, where the rule in Settings allows it.
        </>
      }
    >
      <Card className="mb-4" title="This device">
        <KeyValueList>
          <KeyValueRow label="Internet address" mono>{data?.you.ip ?? (loading ? "…" : "Not visible here")}</KeyValueRow>
          <KeyValueRow label="Registered for">{data ? (data.you.matches.length ? data.you.matches.join(", ") : "No shop") : "…"}</KeyValueRow>
          <KeyValueRow label="Check-in rule">{data ? `${RULE[data.rule] ?? data.rule} (geofence ${data.fence} m)` : "…"}</KeyValueRow>
        </KeyValueList>
      </Card>
      {data && data.shops.length === 0 && <Card><EmptyState title="No shops you look after" /></Card>}
      <div className="grid gap-4 xl:grid-cols-2">
        {data?.shops.map((s) => <ShopCard key={s.code} shop={s} you={data.you} onRemove={(net) => setRemoving({ shop: s, net })} />)}
      </div>
      <ConfirmDialog open={!!removing} onClose={() => setRemoving(null)} onConfirm={remove} tone="danger"
        title={`Remove ${removing?.net.address ?? ""}?`}
        message={`Check-ins from that network will no longer count as at ${removing?.shop.name ?? "the shop"}.`}
        confirmLabel="Remove it" />
    </PageShell>
  );
}

function ShopCard({ shop, you, onRemove }: { shop: Shop; you: Networks["you"]; onRemove: (n: Net) => void }) {
  const [address, setAddress] = React.useState("");
  const [label, setLabel] = React.useState("");
  const [busy, setBusy] = React.useState<string | null>(null);
  const add = async (useMine: boolean) => {
    setBusy(useMine ? "mine" : "typed");
    try {
      const out = await sxSend<{ message: string }>("POST", "people/networks",
        { locationCode: shop.code, address: useMine ? undefined : address, label: label || (useMine ? "Shop Wi-Fi" : undefined) },
        { idempotencyKey: true });
      toast.success(out.message);
      setAddress(""); setLabel("");
      mutateSx("people/networks");
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(null); }
  };
  const here = async () => {
    if (!navigator.geolocation) { toast.error("This browser cannot tell where it is."); return; }
    setBusy("pos");
    navigator.geolocation.getCurrentPosition(async (p) => {
      try {
        const out = await sxSend<{ message: string }>("POST", "people/position",
          { locationCode: shop.code, lat: p.coords.latitude, lng: p.coords.longitude });
        toast.success(out.message);
        mutateSx("people/networks");
      } catch (e) { toast.error(errorMessage(e)); }
      finally { setBusy(null); }
    }, () => { toast.error("The browser would not share its location."); setBusy(null); }, { enableHighAccuracy: true, timeout: 15_000 });
  };
  const mineHere = you.matches.includes(shop.code);
  return (
    <Card title={shop.name} subtitle={`${shop.company} · ${shop.code}`}
      meta={shop.networks.length ? <StatusPill tone="good" label={`${shop.networks.length} network${shop.networks.length === 1 ? "" : "s"}`} /> : <StatusPill tone="warn" label="No network yet" />}>
      {shop.networks.length > 0 && (
        <ul className="mb-3 divide-y divide-line rounded-lg border border-line text-[13px]">
          {shop.networks.map((n) => (
            <li key={n.id} className="flex items-center justify-between gap-2 px-3 py-2">
              <span className="min-w-0">
                <span className="font-mono">{n.address}</span>{n.label ? ` · ${n.label}` : ""}
                <span className="block text-[12px] text-muted">
                  Added {formatDateShort(n.addedAt)}{n.addedBy ? ` by ${n.addedBy}` : ""} &middot; {n.lastMatchedAt ? `last check-in ${formatDateShort(n.lastMatchedAt)}` : "no check-ins yet"}
                </span>
              </span>
              <Button size="sm" variant="ghost" icon={Trash2} aria-label={`Remove ${n.address}`} onClick={() => onRemove(n)} />
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" icon={Wifi} loading={busy === "mine"} disabled={!you.ip || mineHere} onClick={() => add(true)}>
          {mineHere ? "This device's network is registered" : "Use this device's network"}
        </Button>
        <Button icon={Crosshair} loading={busy === "pos"} onClick={here}>
          {shop.lat !== null ? "Move the shop to where I am" : "Set the shop to where I am"}
        </Button>
      </div>
      <p className="mt-2 text-[12px] text-muted">
        {shop.lat !== null ? `Position ${shop.lat.toFixed(5)}, ${shop.lng?.toFixed(5)}.` : "No position set, so a phone's location cannot count here."}
      </p>
      <details className="mt-3 text-[13px]">
        <summary className="cursor-pointer text-brand-deep">Type an address instead</summary>
        <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <TextField label="Address or range" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="94.200.12.34" />
          <TextField label="Label" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Shop Wi-Fi" />
          <Button loading={busy === "typed"} disabled={!address.trim()} onClick={() => add(false)}>Add</Button>
        </div>
      </details>
    </Card>
  );
}
