#!/usr/bin/env node
/**
 * §3.1 — fails the build if any token pair drops below its WCAG floor.
 * Reads app/globals.css, resolves the hexes and the color-mix() expressions
 * we actually depend on, and asserts the ratios the brief names.
 *
 * Dependency-free on purpose: it runs in CI before `next build`.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const css = readFileSync(join(root, "app", "globals.css"), "utf8");

/* ---------- colour maths ---------------------------------------------- */
const hex = (h) => {
  const s = h.replace("#", "").trim();
  const f = s.length === 3 ? s.split("").map((c) => c + c).join("") : s;
  return [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16));
};
const mix = (a, b, pct) => a.map((v, i) => Math.round((v * pct + b[i] * (100 - pct)) / 100));
const lum = (rgb) => {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
};

/* ---------- read the raw tokens out of globals.css --------------------- */
function token(name) {
  const m = css.match(new RegExp(`--${name}:\\s*(#[0-9A-Fa-f]{3,8})`));
  if (!m) throw new Error(`token --${name} not found in app/globals.css`);
  return hex(m[1]);
}

const WHITE = [255, 255, 255];
const BLACK = [0, 0, 0];

const T = {
  brand: token("brand"),
  brandInk: token("brand-ink"),
  brandDeep: token("brand-deep"),
  paper: token("paper"),
  surface: token("surface"),
  cream: token("cream"),
  line: token("line"),
  lineStrong: token("line-strong"),
  text: token("text"),
  muted: token("muted"),
  good: token("good"),
  warn: token("warn"),
  bad: token("bad"),
  info: token("info"),
};

/* derived, mirroring the color-mix() in globals.css */
const D = {
  primary: T.brandDeep,
  primaryDeep: mix(T.brandDeep, BLACK, 76),
  primarySoft: mix(T.brand, WHITE, 16),
  goldLight: mix(T.brand, WHITE, 42),
  brandSoft: mix(T.brand, WHITE, 20),
  goodInk: mix(T.good, BLACK, 92),
  warnInk: mix(T.warn, BLACK, 85),
  badInk: mix(T.bad, BLACK, 90),
  infoInk: mix(T.info, BLACK, 85),
  warnSoft: mix(T.warn, WHITE, 11),
  infoSoft: mix(T.info, WHITE, 11),
  goodSoft: hex("#DFF3E6"),
  badSoft: hex("#FDE7E7"),
  /* .sx-hero re-scopes --muted; the hero background is the 40% stop */
  heroBg: mix(T.brand, WHITE, 40),
  heroMuted: hex("#403B33"),
  heroBrandDeep: mix(T.brandDeep, BLACK, 80),
};

/* ---------- the assertions -------------------------------------------- */
const AA_TEXT = 4.5;   // body text
const AA_LARGE = 3.0;  // >=24px or >=19px bold
const AA_UI = 3.0;     // WCAG 1.4.11 non-text contrast

const checks = [
  ["body text on paper",            T.text, T.paper,            AA_TEXT],
  ["body text on surface",          T.text, T.surface,          AA_TEXT],
  ["body text on cream",            T.text, T.cream,            AA_TEXT],
  ["muted text on paper",           T.muted, T.paper,           AA_TEXT],
  ["muted text on surface",         T.muted, T.surface,         AA_TEXT],
  ["ink on brand (the ONLY text allowed on --brand)", T.brandInk, T.brand, AA_TEXT],
  ["brand-deep as text on surface", T.brandDeep, T.surface,     AA_TEXT],
  ["brand-deep as text on paper",   T.brandDeep, T.paper,       AA_TEXT],
  ["white on primary button",       WHITE, D.primary,           AA_TEXT],
  ["white on primary pressed",      WHITE, D.primaryDeep,       AA_TEXT],
  ["ink on active nav",             T.brandInk, T.brand,       AA_TEXT],
  ["ink on brand-soft wash",        T.text, D.brandSoft,        AA_TEXT],
  ["good ink on good wash",         D.goodInk, D.goodSoft,      AA_TEXT],
  ["warn ink on warn wash",         D.warnInk, D.warnSoft,      AA_TEXT],
  ["bad ink on bad wash",           D.badInk, D.badSoft,        AA_TEXT],
  ["info ink on info wash",         D.infoInk, D.infoSoft,      AA_TEXT],
  ["good ink on surface",           D.goodInk, T.surface,       AA_TEXT],
  ["warn ink on surface",           D.warnInk, T.surface,       AA_TEXT],
  ["bad ink on surface",            D.badInk, T.surface,        AA_TEXT],
  ["info ink on surface",           D.infoInk, T.surface,       AA_TEXT],
  ["text on hero gold",             T.text, D.heroBg,           AA_TEXT],
  ["hero muted on hero gold",       D.heroMuted, D.heroBg,      AA_TEXT],
  ["brand-deep on hero gold (re-scoped)", D.heroBrandDeep, D.heroBg, AA_TEXT],
  /* non-text: control borders and status marks */
  ["control border on surface",     T.lineStrong, T.surface,    AA_UI],
  ["control border on paper",       T.lineStrong, T.paper,      AA_UI],
  ["focus ring on paper",           T.brandDeep, T.paper,       AA_UI],
  ["focus ring on surface",         T.brandDeep, T.surface,     AA_UI],
  ["good dot on surface",           T.good, T.surface,          AA_UI],
  ["warn dot on surface",           T.warn, T.surface,          AA_UI],
  ["bad dot on surface",            T.bad, T.surface,           AA_UI],
  ["info dot on surface",           T.info, T.surface,          AA_UI],
  ["chart primary on surface",      D.primary, T.surface,       AA_UI],
  ["large figure in brand-deep on surface", T.brandDeep, T.surface, AA_LARGE],
];

/* the rule that is stated as a prohibition, so assert the prohibition */
const forbidden = [
  ["white text on --brand is forbidden (it is 2.7:1)", WHITE, T.brand, AA_TEXT],
  ["--warn as small text is forbidden", T.warn, T.surface, AA_TEXT],
];

let failed = 0;
const pad = (s, n) => s.padEnd(n);
console.log("Contrast gate — app/globals.css\n");
for (const [label, fg, bg, floor] of checks) {
  const r = ratio(fg, bg);
  const ok = r >= floor;
  if (!ok) failed++;
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${pad(label, 46)} ${r.toFixed(2)}:1  (needs ${floor.toFixed(1)})`);
}
console.log("");
for (const [label, fg, bg, floor] of forbidden) {
  const r = ratio(fg, bg);
  const stillBad = r < floor;
  if (!stillBad) {
    console.log(`  note  ${label} — it now passes at ${r.toFixed(2)}:1, so the rule may be relaxed deliberately.`);
  } else {
    console.log(`  ok    ${pad(label, 46)} ${r.toFixed(2)}:1 — correctly below ${floor.toFixed(1)}, so the token must not be used that way`);
  }
}


/* ---------- §3.4 chart palette: contrast + colour-blind separation ------ */
const CHART = Array.from({ length: 8 }, (_, i) => token(`chart-${i + 1}`));

/* Brettel-style dichromat simulation, good enough to catch a bad neighbour */
function srgbToLin(c) { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }
function linToSrgb(v) { const c = v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055; return Math.max(0, Math.min(255, Math.round(c * 255))); }
function simulate(rgb, kind) {
  const [r, g, b] = rgb.map(srgbToLin);
  const L = 0.31399022 * r + 0.63951294 * g + 0.04649755 * b;
  const M = 0.15537241 * r + 0.75789446 * g + 0.08670142 * b;
  const S = 0.01775239 * r + 0.10944209 * g + 0.87256922 * b;
  let L2 = L, M2 = M, S2 = S;
  if (kind === "protan") L2 = 1.05118294 * M - 0.05116099 * S;
  if (kind === "deutan") M2 = 0.9513092 * L + 0.04866992 * S;
  const rr = 5.47221206 * L2 - 4.6419601 * M2 + 0.16963708 * S2;
  const gg = -1.1252419 * L2 + 2.29317094 * M2 - 0.1678952 * S2;
  const bb = 0.02980165 * L2 - 0.19318073 * M2 + 1.16364789 * S2;
  return [linToSrgb(rr), linToSrgb(gg), linToSrgb(bb)];
}
/* CIE76 dE on sRGB->Lab */
function toLab(rgb) {
  const [r, g, b] = rgb.map(srgbToLin);
  let x = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047;
  let y = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 1.0;
  let z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  [x, y, z] = [f(x), f(y), f(z)];
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
const dE = (a, b) => { const la = toLab(a), lb = toLab(b); return Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2]); };

console.log("Chart palette (8 fixed slots)\n");
CHART.forEach((c, i) => {
  for (const [bgName, bg] of [["surface", T.surface], ["paper", T.paper]]) {
    const r = ratio(c, bg);
    const ok = r >= AA_UI;
    if (!ok) failed++;
    if (!ok) console.log(`  FAIL  slot ${i + 1} on ${bgName} ${r.toFixed(2)}:1 (needs 3.0)`);
  }
});
let worst = { d: Infinity, label: "" };
for (let i = 0; i + 1 < CHART.length; i++) {
  const pairs = [
    ["full colour", CHART[i], CHART[i + 1], 15],
    ["protanopia", simulate(CHART[i], "protan"), simulate(CHART[i + 1], "protan"), 13],
    ["deuteranopia", simulate(CHART[i], "deutan"), simulate(CHART[i + 1], "deutan"), 13],
  ];
  for (const [vision, a, b, floor] of pairs) {
    const d = dE(a, b);
    if (d < worst.d) worst = { d, label: `slots ${i + 1}/${i + 2} under ${vision}` };
    if (d < floor) { failed++; console.log(`  FAIL  slots ${i + 1}/${i + 2} under ${vision}: dE ${d.toFixed(1)} (needs ${floor})`); }
  }
}
console.log(`  ok    8 slots clear 3:1 on surface and paper; closest neighbours ${worst.label} at dE ${worst.d.toFixed(1)}`);

/* grep for the one mistake this gate exists to prevent */
const appDirs = ["app", "components", "lib"];
import { readdirSync, statSync } from "node:fs";
function walk(dir, out = []) {
  let entries;
  try { entries = readdirSync(join(root, dir)); } catch { return out; }
  for (const e of entries) {
    const rel = join(dir, e);
    const st = statSync(join(root, rel));
    if (st.isDirectory()) walk(rel, out);
    else if (/\.(tsx?|css)$/.test(e)) out.push(rel);
  }
  return out;
}
const files = appDirs.flatMap((d) => walk(d));
const offenders = [];
for (const f of files) {
  const src = readFileSync(join(root, f), "utf8");
  if (f.endsWith("globals.css")) continue;
  src.split("\n").forEach((line, i) => {
    if (/text-white[^\s"'`]*\s*[^"'`]*bg-brand\b/.test(line) || /bg-brand\b[^"'`]*text-white\b/.test(line)) {
      offenders.push(`${f}:${i + 1}  white text on bg-brand`);
    }
    const m = line.match(/#[0-9A-Fa-f]{6}\b/);
    /* A hex is allowed only where it cannot be a token: the browser's own
       theme-color meta, and the fallback a brand value needs before the
       database has been read. Each one must say so on the line. */
    const excused = /allow-hex:/.test(line);
    if (m && !excused && !/\/\*|\/\/|check-contrast|DESIGN-TOKENS/.test(line)) {
      offenders.push(`${f}:${i + 1}  hard-coded hex ${m[0]} — use a token, or say why with an allow-hex: note`);
    }
  });
}
if (offenders.length) {
  console.log("\nToken rule breaches:");
  for (const o of offenders) console.log("  FAIL  " + o);
  failed += offenders.length;
}

/* ---------- every company's own colours ------------------------------- *
 * A company sets its own three brand values, so checking only the defaults
 * in globals.css would guarantee nothing about what people actually see.
 * These are read from the seed, which is where the shipped schemes live.  */
const companySrc = readFileSync(join(root, "server/structure.ts"), "utf8");
const schemes = [...companySrc.matchAll(
  /code: "([A-Z]+)", name: "([^"]+)"[\s\S]*?brand: "(#[0-9A-Fa-f]{6})", brandInk: "(#[0-9A-Fa-f]{6})", brandDeep: "(#[0-9A-Fa-f]{6})"/g,
)].map((m) => ({ code: m[1], name: m[2], brand: m[3], ink: m[4], deep: m[5] }));

console.log("\nCompany brand schemes");
if (schemes.length === 0) {
  console.log("  FAIL  no company schemes found in server/structure.ts");
  failed++;
}
for (const sch of schemes) {
  const brand = hex(sch.brand), ink = hex(sch.ink), deep = hex(sch.deep);
  const rows = [
    [`ink on brand`, ink, brand, AA_TEXT],
    [`brand-deep as text on surface`, deep, T.surface, AA_TEXT],
    [`brand-deep as text on paper`, deep, T.paper, AA_TEXT],
    [`white on the primary button`, WHITE, deep, AA_TEXT],
    [`text on the hero wash`, T.text, mix(brand, WHITE, 40), AA_TEXT],
    /* --brand is a FILL, and a filled control is identified by the ink on
       it, which row one already checks. The token meant to be a line, an
       icon or a link on white is --brand-deep, so that is what has to clear
       the non-text floor. Al Mazaya's yellow is the case that proves it:
       #FDDE09 is 1.3:1 on white and could never be a border. */
    [`brand-deep as a boundary on surface`, deep, T.surface, AA_UI],
  ];
  const bad = rows.filter(([, fg, bg, floor]) => ratio(fg, bg) < floor);
  if (bad.length === 0) {
    console.log(`  ok    ${sch.code.padEnd(6)} ${sch.name.slice(0, 38).padEnd(40)} 6 pairs clear`);
  } else {
    for (const [label, fg, bg, floor] of bad) {
      console.log(`  FAIL  ${sch.code.padEnd(6)} ${label} ${ratio(fg, bg).toFixed(2)}:1 (needs ${floor})`);
      failed++;
    }
  }
}

console.log("");
if (failed) {
  console.error(`Contrast gate FAILED: ${failed} problem(s).`);
  process.exit(1);
}
console.log(`Contrast gate passed: ${checks.length} pairs, ${schemes.length} company schemes, no token breaches.`);
