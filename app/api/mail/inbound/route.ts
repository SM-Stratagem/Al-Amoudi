/**
 * Resend's email.received webhook: mail for someone's mailbox. No sign-in;
 * the request proves itself with its signature (server/mailbox.ts). The raw
 * body is read as text because the signature is over the exact bytes.
 */
import { after, NextResponse, type NextRequest } from "next/server";
import { getCtx } from "@/server/ctx";
import { receive } from "@/server/mailbox";
import { pushPending } from "@/server/messaging";
import { logError } from "@/server/errorlog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const raw = await req.text();
  if (raw.length > 1_000_000) return NextResponse.json({ error: "Too big." }, { status: 413 });
  const headers: Record<string, string> = {};
  req.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
  try {
    const ctx = await getCtx();
    const out = await receive(ctx, raw, headers);
    if (out.status === 200 && Number(out.body.filed ?? 0) > 0) {
      after(async () => { try { await pushPending(await getCtx()); } catch { /* the daily sweep catches it */ } });
    }
    return NextResponse.json(out.body, { status: out.status });
  } catch (e) {
    await logError({ route: "POST mail/inbound", message: e instanceof Error ? e.message : String(e), status: 502,
      stack: e instanceof Error ? e.stack ?? null : null });
    /* Resend tries again later; every email is filed once. */
    return NextResponse.json({ error: "Not filed; try again." }, { status: 502 });
  }
}
