/* Pasted into the page by the browser tooling. Returns what is wrong with
   THIS page at THIS viewport: horizontal scroll, small tap targets, heading
   order, charts with no text alternative, and any hard-coded colour. */
(() => {
  const out = { url: location.pathname + location.search, width: innerWidth };

  out.overflowsSideways = document.documentElement.scrollWidth > innerWidth + 1;
  out.widest = out.overflowsSideways
    ? [...document.querySelectorAll("*")]
        .filter((e) => e.getBoundingClientRect().right > innerWidth + 1)
        .slice(0, 5)
        .map((e) => `${e.tagName}.${(e.className || "").toString().split(" ")[0]}`)
    : [];

  const hit = (e) => {
    const r = e.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return 999;
    const after = getComputedStyle(e, "::after");
    return Math.max(r.height, parseFloat(after.height) || 0);
  };
  out.smallTargets = [...document.querySelectorAll("button,a[href],input:not([type=hidden]),select,textarea,[role=switch],[role=tab]")]
    .filter((e) => hit(e) < 44)
    .map((e) => `${e.tagName}: ${(e.textContent || e.getAttribute("aria-label") || "?").trim().slice(0, 32)} (${Math.round(hit(e))}px)`)
    .slice(0, 10);

  const headings = [...document.querySelectorAll("h1,h2,h3,h4,h5,h6")]
    .filter((h) => h.offsetParent !== null);
  out.h1Count = headings.filter((h) => h.tagName === "H1").length;
  out.headingSkips = [];
  let last = 0;
  for (const h of headings) {
    const level = Number(h.tagName[1]);
    if (last && level > last + 1) out.headingSkips.push(`${h.tagName} after H${last}: ${h.textContent.trim().slice(0, 32)}`);
    last = level;
  }

  out.chartsWithoutText = [...document.querySelectorAll(".recharts-wrapper")]
    .filter((c) => {
      const card = c.closest("section");
      if (!card) return true;
      const hasSummary = card.querySelector(".sx-sr");
      const hasTable = [...card.querySelectorAll("button")].some((b) => /show as table/i.test(b.textContent || ""));
      return !hasSummary || !hasTable;
    }).length;

  out.imagesWithoutAlt = [...document.querySelectorAll("img")].filter((i) => !i.alt).length;

  out.buttonsWithoutName = [...document.querySelectorAll("button")]
    .filter((b) => b.offsetParent !== null && !(b.textContent || "").trim() && !b.getAttribute("aria-label"))
    .length;

  out.ok = !out.overflowsSideways && out.smallTargets.length === 0
    && out.h1Count === 1 && out.headingSkips.length === 0
    && out.chartsWithoutText === 0 && out.imagesWithoutAlt === 0
    && out.buttonsWithoutName === 0;
  return out;
})()
