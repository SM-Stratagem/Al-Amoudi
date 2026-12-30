/** Training videos: each person sees the topics for what they can open; only settings.manage saves a link, and only an https one. */
import "./test-db.ts";
import test from "node:test";
import assert from "node:assert/strict";

const { getCtx } = await import("./ctx.ts");
const { handle } = await import("./gateway.ts");
const { userToSession } = await import("./session.ts");
const ctx = await getCtx();

async function asRole(role: string) {
  const row = await ctx.store.one<{ id: number; email: string; name: string; role: string; active: number; two_factor_enabled: number }>(
    "SELECT id, email, name, role, active, two_factor_enabled FROM users WHERE role = ? AND active = 1 ORDER BY id LIMIT 1", [role]);
  assert.ok(row, `the fixture should hold an active ${role}`);
  return userToSession(ctx, row!);
}
const call = async (role: string, method: string, path: string, body?: unknown) =>
  handle({ method, path, query: {}, body, user: await asRole(role), headers: {} });
type List = { rows: Array<{ key: string; section: string; url: string | null }>; ready: number; canEdit: boolean };

test("training: staff see their own topics only; the owner sees the rest and can save a link", async () => {
  const staff = (await call("employee", "GET", "training/videos")).body as List;
  const sections = new Set(staff.rows.map((r) => r.section));
  assert.ok(sections.has("Getting started") && sections.has("My workplace"));
  assert.ok(!sections.has("Sales") && !sections.has("Administration"), [...sections].join(", "));
  assert.equal(staff.canEdit, false);
  assert.equal((await call("employee", "PUT", "training/video", { key: "checkin", url: "https://example.com/v" })).status, 403);

  const owner = (await call("owner", "GET", "training/videos")).body as List;
  assert.ok(owner.rows.length > staff.rows.length && owner.canEdit);
  assert.equal((await call("owner", "PUT", "training/video", { key: "checkin", url: "javascript:alert(1)" })).status, 400);
  assert.equal((await call("owner", "PUT", "training/video", { key: "nope", url: "https://example.com/v" })).status, 404);
  assert.equal((await call("owner", "PUT", "training/video", { key: "checkin", url: "https://example.com/checkin" })).status, 200);
  const after = (await call("employee", "GET", "training/videos")).body as List;
  assert.equal(after.rows.find((r) => r.key === "checkin")?.url, "https://example.com/checkin");
  assert.equal(after.ready, 1);
  assert.equal((await call("owner", "PUT", "training/video", { key: "checkin", url: "" })).status, 200, "an empty link removes it");
});
