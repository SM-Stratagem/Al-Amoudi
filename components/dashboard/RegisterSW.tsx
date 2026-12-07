"use client";
import * as React from "react";

export function RegisterSW() {
  React.useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;
    const onLoad = () => { void navigator.serviceWorker.register("/sw.js").catch(() => {}); };
    window.addEventListener("load", onLoad);
    return () => window.removeEventListener("load", onLoad);
  }, []);
  return null;
}
