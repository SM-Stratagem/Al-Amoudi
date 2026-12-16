"use client";
/**
 * "Notifications on this device": a self-contained card that switches app
 * notifications on or off for the browser it is open in. It asks the
 * browser's permission, subscribes through the service worker with the
 * server's public key (GET push/key), and tells the server where to send
 * (POST account/push). Codes, tasks, leave decisions and the rest then
 * arrive as notifications on this phone or PC.
 *
 * On an iPhone or iPad, a web page can only show notifications once it has
 * been added to the home screen and opened from there. The card says so.
 */
import * as React from "react";
import { Bell, BellOff, Send } from "lucide-react";
import { Badge, Button, Card } from "@/components/sx";
import { useSx } from "@/lib/sx/hooks";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";

type Support = "checking" | "ok" | "ios-install" | "unsupported" | "denied";

const RESYNC_KEY = "pf_push_synced_at";

function isIos(): boolean {
  const ua = navigator.userAgent;
  /* iPadOS says it is a Mac; a touch screen gives it away. */
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

function isInstalled(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  return window.matchMedia?.("(display-mode: standalone)").matches || nav.standalone === true;
}

function supportNow(): Support {
  const capable = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  if (!capable) return isIos() && !isInstalled() ? "ios-install" : "unsupported";
  if (Notification.permission === "denied") return "denied";
  return "ok";
}

/** "Chrome on Android": enough for a person to tell their devices apart. */
function deviceName(): string {
  const ua = navigator.userAgent;
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? "iPad"
    : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Macintosh/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "this device";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /OPR\//.test(ua) ? "Opera"
    : /SamsungBrowser\//.test(ua) ? "Samsung Internet" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "browser";
  return isInstalled() ? `App on ${os}` : `${browser} on ${os}`;
}

function keyBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const b64 = (b64url + "=".repeat((4 - (b64url.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return false;
  const x = new Uint8Array(a);
  return x.length === b.length && x.every((v, i) => v === b[i]);
}

async function registration(): Promise<ServiceWorkerRegistration> {
  /* In production the app registers the worker on load; in development it
     does not, so this does it when asked. */
  const existing = await navigator.serviceWorker.getRegistration();
  if (!existing) await navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" });
  return navigator.serviceWorker.ready;
}

export function PushToggle({ className }: { className?: string }) {
  const key = useSx<{ publicKey: string | null }>("push/key");
  const publicKey = key.data?.publicKey ?? null;
  const [support, setSupport] = React.useState<Support>("checking");
  const [on, setOn] = React.useState(false);
  const [busy, setBusy] = React.useState<"on" | "off" | "test" | null>(null);

  /* Where this browser stands: supported, allowed, already subscribed. A
     subscription made with keys the administrator has since replaced will
     never receive anything, so it is dropped and shown as off. */
  React.useEffect(() => {
    let live = true;
    const s = supportNow();
    setSupport(s);
    if (s !== "ok" || key.data === undefined) return;
    void (async () => {
      try {
        const reg = await navigator.serviceWorker.getRegistration();
        const sub = await reg?.pushManager.getSubscription();
        if (!sub) { if (live) setOn(false); return; }
        if (!publicKey || !sameKey(sub.options.applicationServerKey, keyBytes(publicKey))) {
          await sub.unsubscribe().catch(() => {});
          if (live) setOn(false);
          return;
        }
        /* Remind the server once a day: it drops a device that stops
           answering, and the browser would never know. */
        let last = 0;
        try { last = Number(localStorage.getItem(RESYNC_KEY) ?? 0); } catch { /* private mode */ }
        if (Date.now() - last > 86_400_000) {
          const json = sub.toJSON();
          await sxSend("POST", "account/push", { endpoint: json.endpoint, keys: json.keys, device: deviceName() })
            .then(() => { try { localStorage.setItem(RESYNC_KEY, String(Date.now())); } catch { /* private mode */ } })
            .catch(() => {});
        }
        if (live) setOn(true);
      } catch {
        if (live) setOn(false);
      }
    })();
    return () => { live = false; };
  }, [key.data, publicKey]);

  const switchOn = async () => {
    if (!publicKey) return;
    setBusy("on");
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setSupport(permission === "denied" ? "denied" : "ok");
        toast.info("Notifications were not allowed, so they are still off.");
        return;
      }
      const reg = await registration();
      const old = await reg.pushManager.getSubscription();
      if (old && !sameKey(old.options.applicationServerKey, keyBytes(publicKey))) await old.unsubscribe();
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
      const json = sub.toJSON();
      await sxSend("POST", "account/push", { endpoint: json.endpoint, keys: json.keys, device: deviceName() });
      try { localStorage.setItem(RESYNC_KEY, String(Date.now())); } catch { /* private mode */ }
      setOn(true);
      toast.success("Notifications are on for this device.");
    } catch (e) {
      toast.error(e instanceof DOMException
        ? "This browser would not switch notifications on. Try again, or use another browser."
        : errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const switchOff = async () => {
    setBusy("off");
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        await sxSend("DELETE", "account/push", { endpoint: sub.endpoint }).catch(() => {});
        await sub.unsubscribe();
      }
      setOn(false);
      toast.success("Notifications are off for this device.");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const sendTest = async () => {
    setBusy("test");
    try {
      const out = await sxSend<{ ok: boolean; message: string }>("POST", "account/push/test");
      if (out.ok) toast.success(out.message); else toast.error(out.message);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const ready = support === "ok" && key.data !== undefined && publicKey !== null;

  return (
    <Card
      className={className}
      title="Notifications on this device"
      subtitle="Get sign-in codes, tasks and replies on this phone or computer, even when the app is closed."
      meta={support === "ok" && publicKey ? <Badge tone={on ? "good" : "neutral"}>{on ? "On" : "Off"}</Badge> : undefined}
    >
      <div className="flex flex-col gap-3 text-[13px]">
        {support === "checking" || (support === "ok" && key.data === undefined && !key.error) ? (
          <p className="text-muted">Checking this device…</p>
        ) : support === "ios-install" ? (
          <p>
            On an iPhone or iPad, notifications work only from the app on your home screen.
            Tap the Share button, then <strong>Add to Home Screen</strong>. Open the app from there and come back to this page.
          </p>
        ) : support === "unsupported" ? (
          <p>This browser cannot show notifications. Try Chrome, Edge, Firefox or Safari.</p>
        ) : support === "denied" ? (
          <p>
            Notifications are blocked for this site. Allow them in your browser&rsquo;s site settings, then reload this page.
          </p>
        ) : key.error ? (
          <p className="text-muted">We could not check whether notifications are set up. Reload the page to try again.</p>
        ) : !publicKey ? (
          <p className="text-muted">Notifications are not set up yet. The administrator has to switch them on first.</p>
        ) : (
          <>
            <p className="text-muted">
              {on
                ? "This device will show a notification when there is something for you. Each phone or computer is switched on separately."
                : "Switch this on and your browser will ask whether this site may show notifications. Say yes."}
            </p>
            <div className="flex flex-wrap gap-2">
              {on ? (
                <>
                  <Button icon={Send} loading={busy === "test"} disabled={busy !== null} onClick={() => void sendTest()}>
                    Send a test
                  </Button>
                  <Button variant="ghost" icon={BellOff} loading={busy === "off"} disabled={busy !== null} onClick={() => void switchOff()}>
                    Switch off
                  </Button>
                </>
              ) : (
                <Button variant="primary" icon={Bell} loading={busy === "on"} disabled={!ready || busy !== null} onClick={() => void switchOn()}>
                  Switch on
                </Button>
              )}
            </div>
          </>
        )}
      </div>
    </Card>
  );
}

export default PushToggle;
