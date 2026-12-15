"use client";
import * as React from "react";

export function RegisterSW() {
  React.useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;
    const onLoad = () => {
      /* updateViaCache "none" so a fixed sw.js reaches every browser on its
         next visit, rather than whenever the HTTP cache lets it go. */
      void navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" })
        .then((reg) => reg.update())
        .catch(() => {});
    };
    if (document.readyState === "complete") onLoad();
    else window.addEventListener("load", onLoad);
    return () => window.removeEventListener("load", onLoad);
  }, []);
  return null;
}
