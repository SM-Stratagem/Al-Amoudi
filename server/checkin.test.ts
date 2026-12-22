/**
 * Wi-Fi check-in, the pure part: reading an address in either family,
 * deciding what may be registered as a shop's network, matching a request
 * against it, and trusting only the headers our own proxy sets. No database.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  checkNetwork, clientAddress, dayFromClock, formatIp, hhmm, ipMatches, localMoment, metresBetween,
  parseIp, parseNetwork, realDate, validAddress,
} from "./people.ts";

const canon = (s: string) => { const ip = parseIp(s); return ip ? formatIp(ip) : null; };

test("IPv4 is read strictly", () => {
  assert.equal(canon("94.200.12.34"), "94.200.12.34");
  assert.equal(canon(" 8.8.8.8 "), "8.8.8.8");
  for (const bad of ["256.1.1.1", "1.2.3", "1.2.3.4.5", "01.2.3.4", "1.2.3.04", "a.b.c.d", "", "1..2.3", "1.2.3.4/24"]) {
    assert.equal(parseIp(bad), null, `${bad} is not an address`);
  }
});

test("IPv6 is read in every spelling and written one way", () => {
  assert.equal(canon("2001:0db8:0000:0000:0000:0000:0000:0001"), "2001:db8::1");
  assert.equal(canon("2001:DB8::1"), "2001:db8::1");
  assert.equal(canon("2001:db8:0:0:1:0:0:1"), "2001:db8::1:0:0:1", "the first of two equal zero runs is compressed");
  assert.equal(canon("2001:db8:0:1:1:1:1:1"), "2001:db8:0:1:1:1:1:1", "a single zero group is not compressed");
  assert.equal(canon("::"), "::");
  assert.equal(canon("::1"), "::1");
  assert.equal(canon("1::"), "1::");
  assert.equal(canon("1:2:3:4:5:6:7::"), "1:2:3:4:5:6:7:0");
  assert.equal(canon("fe80::1:2"), "fe80::1:2");
  assert.equal(canon("64:ff9b::192.0.2.33"), "64:ff9b::c000:221", "a dotted tail fills the last two groups");
  for (const bad of [":", ":::::", "abc:def", "1:::2", "1::2::3", "1:2:3:4:5:6:7:8:9", "1:2:3:4:5:6:7:8::",
    "12345::1", "g::1", ":1", "1:", "fe80::1%eth0", "::ffff:1.2.3.256"]) {
    assert.equal(parseIp(bad), null, `${bad} is not an address`);
  }
});

test("an IPv4 address carried inside IPv6 is the IPv4 address", () => {
  assert.deepEqual(parseIp("::ffff:94.200.1.2"), parseIp("94.200.1.2"));
  assert.deepEqual(parseIp("::FFFF:5ec8:0102"), parseIp("94.200.1.2"));
  assert.equal(canon("::ffff:94.200.1.2"), "94.200.1.2");
  assert.equal(ipMatches("::ffff:94.200.1.2", "94.200.1.2"), true);
  assert.equal(ipMatches("94.200.1.2", "::ffff:94.200.1.2"), true);
  assert.equal(ipMatches("::ffff:94.200.1.9", "94.200.1.0/24"), true);
});

test("a network is read with its range, masked to the range", () => {
  assert.deepEqual(parseNetwork("94.200.12.77/24"), parseNetwork("94.200.12.0/24"));
  assert.equal(parseNetwork("1.2.3.4/24/1"), null);
  assert.equal(parseNetwork("1.2.3.4/"), null);
  assert.equal(parseNetwork("1.2.3.4/33"), null);
  assert.equal(parseNetwork("1.2.3.4/024"), null);
  assert.equal(parseNetwork("2001:db8::/129"), null);
  assert.equal(parseNetwork("::ffff:94.200.12.0/120")?.prefix, 24);
});

test("only a shop's public network may be registered", () => {
  for (const bad of [
    ":", ":::::", "abc:def", "not an address",
    "fe80::1", "fd00::1", "fc00::/7", "::1", "::",
    "100.64.1.1", "100.127.255.255", "169.254.1.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "127.0.0.1",
    "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "10.0.0.0/16",
    "5.0.0.0/8", "94.0.0.0/15", "0.0.0.0/0", "2001::/16", "2001:db8::/31", "ff02::1",
    "1.2.3.4/24/1", "1.2.3.4/", "01.2.3.4",
  ]) {
    assert.equal(validAddress(bad), false, `${bad} must be refused`);
    const r = checkNetwork(bad);
    assert.equal(r.ok, false);
    if (!r.ok) assert.ok(r.reason.length > 10, "a refusal says why");
  }
  for (const good of ["94.200.12.34", "94.200.12.0/24", "94.200.0.0/16", "172.15.0.1", "172.32.0.1", "100.63.0.1",
    "100.128.0.1", "2001:db8:1:2::/64", "2a02:2788::/32", "2001:db8::1/128"]) {
    assert.equal(validAddress(good), true, `${good} must be accepted`);
  }
});

test("a network is saved in one canonical spelling, IPv6 as its /64 unless told otherwise", () => {
  const r = (s: string, o?: { v6Prefix?: number }) => { const c = checkNetwork(s, o); return c.ok ? c.address : c.reason; };
  assert.equal(r("94.200.12.34"), "94.200.12.34");
  assert.equal(r("94.200.12.77/24"), "94.200.12.0/24");
  assert.equal(r("::ffff:94.200.12.34"), "94.200.12.34");
  assert.equal(r("2001:0DB8:0001:0002:aaaa:bbbb:cccc:dddd"), "2001:db8:1:2::/64");
  assert.equal(r("2001:db8:1:2:aaaa:bbbb:cccc:dddd", { v6Prefix: 56 }), "2001:db8:1::/56");
  assert.equal(r("2001:db8:1:2:aaaa:bbbb:cccc:dddd", { v6Prefix: 48 }), "2001:db8:1::/48");
  assert.equal(r("2001:db8:1:2:aaaa:bbbb:cccc:dddd", { v6Prefix: 40 }), "2001:db8:1:2::/64", "outside /48 to /64 falls back to /64");
  assert.equal(r("2001:db8:1:2::9/128"), "2001:db8:1:2::9", "an explicit /128 is kept");
  const c = checkNetwork("2001:db8:1:2::1");
  assert.ok(c.ok && c.family === 6 && c.prefix === 64);
});

test("an IPv6 /64 matches every phone on it, and nothing next door", () => {
  const net = "2001:db8:aa:bb::/64";
  assert.equal(ipMatches("2001:db8:aa:bb:1234:5678:9abc:def0", net), true, "a privacy address on the same /64");
  assert.equal(ipMatches("2001:db8:aa:bb::1", net), true);
  assert.equal(ipMatches("2001:0db8:00aa:00bb:0000:0000:0000:0002", net), true, "expanded form");
  assert.equal(ipMatches("2001:db8:aa:bc::1", net), false, "the next /64");
  assert.equal(ipMatches("94.200.1.2", net), false, "another family never matches");
  assert.equal(ipMatches("2001:db8::1", "2001:DB8::1"), true, "an old exact registration in other case");
  assert.equal(ipMatches("2001:db8::1", "2001:0db8:0:0::1"), true, "an old exact registration in another spelling");
  assert.equal(ipMatches("[2001:db8:aa:bb::5]:443", net), true, "brackets and a port are dropped");
  assert.equal(ipMatches("2001:db8:aa:bb::5", "garbage"), false);
});

test("IPv4 ranges match on their edges", () => {
  assert.equal(ipMatches("203.0.113.5", "203.0.113.0/28"), true);
  assert.equal(ipMatches("203.0.113.15", "203.0.113.0/28"), true);
  assert.equal(ipMatches("203.0.113.16", "203.0.113.0/28"), false);
  assert.equal(ipMatches("94.200.10.0", "94.200.10.0/24"), true);
  assert.equal(ipMatches("94.200.10.255", "94.200.10.0/24"), true);
  assert.equal(ipMatches("94.200.11.0", "94.200.10.0/24"), false);
  assert.equal(ipMatches("94.200.10.4", "94.200.10.4"), true);
  assert.equal(ipMatches("94.200.10.5", "94.200.10.4"), false);
  assert.equal(ipMatches("94.200.10.5", "94.200.10.4/31"), true);
  assert.equal(ipMatches("94.200.10.6", "94.200.10.4/31"), false);
  assert.equal(ipMatches("94.200.10.4:51000", "94.200.10.4"), true, "a port is dropped");
  assert.equal(validAddress("0.0.0.0/0"), false);
});

test("the address comes only from a header our proxy sets", () => {
  const h = { "x-forwarded-for": "198.51.100.1, 94.200.1.2", "x-real-ip": "94.200.1.3", "x-vercel-forwarded-for": "94.200.1.4" };
  assert.deepEqual(clientAddress(h, { VERCEL: "1" }), { ip: "94.200.1.4", family: 4 }, "Vercel's own header first");
  assert.deepEqual(clientAddress({ "x-real-ip": "94.200.1.3", "x-forwarded-for": "198.51.100.1" }, { VERCEL: "1" }),
    { ip: "94.200.1.3", family: 4 }, "then x-real-ip, never the forgeable x-forwarded-for");
  assert.equal(clientAddress({ "x-forwarded-for": "198.51.100.1" }, { VERCEL: "1" }), null);
  assert.equal(clientAddress(h, {}), null, "with no trusted proxy, no address at all");
  assert.equal(clientAddress({ "x-real-ip": "94.200.1.3" }, {}), null);
  assert.deepEqual(clientAddress(h, { PF_TRUST_PROXY: "1" }), { ip: "198.51.100.1", family: 4 }, "a trusted proxy's left-most entry");
  assert.equal(clientAddress(h, { PF_TRUST_PROXY: "yes" }), null, "only exactly 1 turns it on");
  assert.deepEqual(clientAddress({ "x-forwarded-for": "[2001:DB8::1]:443" }, { PF_TRUST_PROXY: "1" }), { ip: "2001:db8::1", family: 6 });
  assert.deepEqual(clientAddress({ "x-forwarded-for": "::ffff:94.200.1.2" }, { PF_TRUST_PROXY: "1" }), { ip: "94.200.1.2", family: 4 });
  assert.deepEqual(clientAddress({ "x-forwarded-for": "94.200.1.2:6000" }, { PF_TRUST_PROXY: "1" }), { ip: "94.200.1.2", family: 4 });
  assert.equal(clientAddress({ "x-forwarded-for": "unknown" }, { PF_TRUST_PROXY: "1" }), null);
});

test("on Railway only x-real-ip counts: its edge overwrites it, and a forged Vercel header is ignored", () => {
  const h = { "x-real-ip": "94.200.1.3", "x-vercel-forwarded-for": "203.0.113.9", "x-forwarded-for": "203.0.113.8" };
  const railway = { RAILWAY_ENVIRONMENT_NAME: "production" };
  assert.deepEqual(clientAddress(h, railway), { ip: "94.200.1.3", family: 4 });
  assert.equal(clientAddress({ "x-vercel-forwarded-for": "203.0.113.9" }, railway), null);
  assert.equal(clientAddress({ "x-vercel-forwarded-for": "203.0.113.9" }, {}), null, "nor anywhere but on Vercel");
});

test("dates and times are real ones", () => {
  assert.equal(realDate("2026-02-28"), "2026-02-28");
  assert.equal(realDate("2028-02-29"), "2028-02-29");
  for (const bad of ["2026-02-30", "2025-13-45", "2026-2-1", "zzz", "", null, "2026-00-10"]) assert.equal(realDate(bad), null);
  assert.equal(hhmm("08:05"), 485);
  assert.equal(hhmm("8:05"), 485);
  assert.equal(hhmm("23:59"), 1439);
  for (const bad of ["23:99", "24:00", "8am", "25:99", "", "08:5"]) assert.equal(hhmm(bad), null, bad);
  assert.equal(localMoment("2026-03-02", "08:25", "Asia/Dubai"), Date.parse("2026-03-02T08:25:00+04:00"));
  assert.equal(localMoment("2026-03-02", "00:30", "Asia/Dubai"), Date.parse("2026-03-02T00:30:00+04:00"));
  assert.equal(localMoment("2026-07-01", "09:00", "Europe/London"), Date.parse("2026-07-01T09:00:00+01:00"), "summer time");
  assert.equal(localMoment("2026-01-01", "09:00", "Europe/London"), Date.parse("2026-01-01T09:00:00Z"));
  assert.equal(localMoment("2026-03-29", "01:30", "Europe/London"), null, "a time the clocks skip");
  assert.equal(localMoment("2026-03-02", "23:99", "Asia/Dubai"), null);
});

test("a day's clock events: odd sequences, overnight, and the edge of lateness", () => {
  const o = { shiftStart: "08:00", grace: 10, timeZone: "Asia/Dubai" };
  const at = (d: string, hm: string) => Date.parse(`${d}T${hm}:00+04:00`);
  const D = "2026-03-02", N = "2026-03-03";
  const inInOut = dayFromClock([{ at: at(D, "08:00"), kind: "in" }, { at: at(D, "09:00"), kind: "in" }, { at: at(D, "12:00"), kind: "out" }], o);
  assert.equal(inInOut?.hours, 4, "a second in while in changes nothing");
  const outIn = dayFromClock([{ at: at(D, "07:00"), kind: "out" }, { at: at(D, "08:00"), kind: "in" }], o);
  assert.equal(outIn?.stillIn, true);
  assert.equal(outIn?.hours, null);
  const inOutOut = dayFromClock([{ at: at(D, "08:00"), kind: "in" }, { at: at(D, "12:00"), kind: "out" }, { at: at(D, "13:00"), kind: "out" }], o);
  assert.equal(inOutOut?.hours, 4, "a stray out after the shift closes adds nothing");
  const night = dayFromClock([{ at: at(D, "22:00"), kind: "in" }, { at: at(N, "02:00"), kind: "out" }], o);
  assert.equal(night?.hours, 4, "an overnight shift counts its hours on the day it started");
  assert.equal(dayFromClock([{ at: at(D, "08:10"), kind: "in" }], o)?.lateMinutes, 0, "exactly at the grace is on time");
  assert.equal(dayFromClock([{ at: at(D, "08:11"), kind: "in" }], o)?.lateMinutes, 11, "a minute past it is late, from the start");
});

test("distances on the ground", () => {
  const dubai = { lat: 25.2048, lng: 55.2708 }, sharjah = { lat: 25.3463, lng: 55.4209 };
  assert.equal(metresBetween(dubai, dubai), 0);
  const d = metresBetween(dubai, sharjah);
  assert.ok(d > 21_500 && d < 22_200, `Dubai to Sharjah is about 21.8 km, got ${d}`);
  assert.ok(Math.abs(metresBetween({ lat: 0, lng: 0 }, { lat: 0, lng: 1 }) - 111_195) < 5, "a degree on the equator");
});
