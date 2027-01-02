"use client";
import * as React from "react";
import { usePathname } from "next/navigation";
import { Clock, Coins, Search, Send, Sparkles, Trash2, X } from "lucide-react";
import { Button, cx, Drawer, DataTable, EmptyState, Skeleton, type Column } from "@/components/sx";
import { useAccess } from "@/lib/sx/me";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { formatNumber, relativeTime } from "@/lib/sx/format";

interface Answer {
  answer: string;
  tables: Array<{ tool: string; what: string; rows: Array<Record<string, unknown>> }>;
  transcript: Array<{ tool: string; what: string; rows: number; refused?: string }>;
  model: string; modelLabel: string; lookups: number;
  free?: boolean; keyFrom?: string | null;
  /* null when the model's price is not on record — never a fake zero. */
  costUsd: number | null; elapsedMs: number;
  /* Set when a model was configured but the built-in answerer ran instead. */
  fellBack?: string;
}

export function AskAI() {
  const { can, me } = useAccess();
  const [open, setOpen] = React.useState(false);
  const pathname = usePathname();
  if (!can("ai.use") || me?.featuresOff?.includes("ai")) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Ask the analyst"
        className="sx-focus fixed bottom-[76px] right-4 z-20 flex h-14 w-14 items-center justify-center rounded-full bg-primary text-white shadow-pop transition-transform hover:scale-105 md:bottom-6 md:right-6"
      >
        <Sparkles size={22} strokeWidth={1.9} aria-hidden="true" />
      </button>
      <AskAIDrawer open={open} onClose={() => setOpen(false)} page={pathname} />
    </>
  );
}

function AskAIDrawer({ open, onClose, page }: { open: boolean; onClose: () => void; page: string }) {
  const { data: setup } = useSx<{
    starters: string[]; tools: Array<{ name: string; what: string }>;
    configured: boolean; freeform: boolean;
    provider: string | null; model: string | null; note: string | null;
  }>(
    open ? "assistant/starters" : null,
  );
  const { data: history } = useSx<{ rows: Array<{ id: number; at: number; question: string }> }>(
    open ? "assistant/history" : null,
  );
  const [question, setQuestion] = React.useState("");
  const [usePage, setUsePage] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [running, setRunning] = React.useState<string[]>([]);
  const [answer, setAnswer] = React.useState<Answer | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const ask = async (q: string) => {
    if (!q.trim()) return;
    setBusy(true); setError(null); setAnswer(null); setRunning([]);
    try {
      const out = await sxSend<Answer>("POST", "assistant/ask", {
        question: q, pageContext: usePage ? page : undefined,
      }, { idempotencyKey: true });
      setRunning(out.transcript.map((t) => t.tool));
      setAnswer(out);
      mutateSx("assistant/history");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer open={open} onClose={onClose} wide
      title="Ask the analyst"
      description={setup?.freeform
        ? `${setup.model} reads with your own access and never changes anything.`
        : "It reads with your own access and never changes anything."}>
      {setup?.note && (
        <p className="mb-3 rounded-lg bg-info-soft px-3 py-2 text-[12px] text-info-ink">{setup.note}</p>
      )}

      <form
        onSubmit={(e) => { e.preventDefault(); void ask(question); }}
        className="mb-4 flex flex-col gap-2"
      >
        <div className="relative">
          <Search size={15} strokeWidth={1.9} aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder={setup?.freeform
              ? "Ask anything about the business"
              : "Ask about stock, sales, customers or data quality"}
            aria-label="Your question"
            className="sx-focus min-h-[44px] w-full rounded-lg border border-line-strong bg-surface pl-9 pr-3 text-[13px] md:min-h-[40px]"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" variant="primary" size="sm" icon={Send} loading={busy}>Ask</Button>
          <label className="flex min-h-[44px] items-center gap-2 text-[12px] md:min-h-0">
            <input type="checkbox" checked={usePage} onChange={(e) => setUsePage(e.target.checked)} className="sx-focus" />
            Use this page as context
          </label>
        </div>
      </form>

      {!answer && !busy && (
        <div className="mb-4">
          <p className="mb-2 text-[12px] font-semibold text-muted">Try one of these</p>
          <ul className="flex flex-col gap-1.5">
            {(setup?.starters ?? []).map((s) => (
              <li key={s}>
                <button type="button" onClick={() => { setQuestion(s); void ask(s); }}
                  className="sx-focus w-full rounded-lg border border-line px-3 py-2 text-left text-[13px] hover:bg-cream">
                  {s}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {busy && (
        <div className="mb-4 flex flex-col gap-2">
          <p className="text-[12px] font-semibold text-muted" aria-live="polite">Looking things up…</p>
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      )}

      {error && <p role="alert" className="mb-4 rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{error}</p>}

      {answer?.fellBack && (
        <p className="mb-3 rounded-lg bg-warn-soft px-3 py-2 text-[12px] text-warn-ink">{answer.fellBack}</p>
      )}

      {answer && (
        <div className="mb-4">
          {/* each data look-up is shown live while it runs */}
          <ol className="mb-3 flex flex-col gap-1">
            {answer.transcript.map((t, i) => (
              <li key={`${t.tool}-${i}`} className="flex items-start gap-2 text-[12px]">
                <span className={cx("mt-1 h-1.5 w-1.5 shrink-0 rounded-full", t.refused ? "bg-bad" : "bg-good")} />
                <span className={t.refused ? "text-bad-ink" : "text-muted"}>
                  {t.what} {t.refused ? `— ${t.refused}` : `${formatNumber(t.rows)} rows.`}
                </span>
              </li>
            ))}
          </ol>
          <p className="text-[13px] leading-relaxed">{answer.answer}</p>

          {answer.tables.map((t) => {
            const rows = t.rows;
            if (rows.length === 0) return null;
            const cols: Array<Column<Record<string, unknown>>> = Object.keys(rows[0]).slice(0, 6).map((k, i) => ({
              key: k,
              /* A route hands back whatever it calls its own columns:
                 location_code from one, salesmanName from another. Both
                 become words, because a column head reading "SalesmanName"
                 is the shape of the database showing through. */
              header: k
                .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
                .replace(/_/g, " ")
                .toLowerCase()
                .replace(/^./, (c) => c.toUpperCase()),
              priority: i,
              numeric: typeof rows[0][k] === "number",
              render: (r) => {
                const v = r[k];
                return typeof v === "number" ? formatNumber(v, Number.isInteger(v) ? 0 : 1) : String(v ?? "—");
              },
            }));
            return (
              <div key={t.tool} className="mt-3">
                <DataTable caption={t.what} columns={cols} rows={rows} rowKey={(r) => JSON.stringify(r)} pageSize={10} />
              </div>
            );
          })}

          <p className="mt-3 flex flex-wrap items-center gap-3 border-t border-line pt-2 text-[11px] text-muted">
            <span>{answer.modelLabel}</span>
            <span className="flex items-center gap-1">
              <Coins size={11} aria-hidden="true" />
              {/* A free model's nought is a figure, not a gap. "$0.0000"
                  reads like a price we failed to work out, which is the
                  opposite of what happened. */}
              {answer.free ? "free"
                : answer.costUsd === null ? "cost not on record"
                : answer.costUsd === 0 ? "no cost"
                : `$${answer.costUsd.toFixed(4)}`}
            </span>
            <span className="flex items-center gap-1">
              <Search size={11} aria-hidden="true" />
              {answer.lookups} {answer.lookups === 1 ? "look-up" : "look-ups"}
            </span>
            <span className="flex items-center gap-1"><Clock size={11} aria-hidden="true" />{answer.elapsedMs} ms</span>
          </p>
        </div>
      )}

      {(history?.rows ?? []).length > 0 && (
        <div className="border-t border-line pt-3">
          <div className="mb-2 flex items-center justify-between">
            <p className="text-[12px] font-semibold text-muted">Your recent chats</p>
            <button
              type="button"
              onClick={async () => { await sxSend("DELETE", "assistant/history"); mutateSx("assistant/history"); }}
              className="sx-focus flex items-center gap-1 rounded text-[12px] text-brand-deep underline"
            >
              <Trash2 size={12} aria-hidden="true" /> Clear
            </button>
          </div>
          <ul className="flex flex-col gap-1">
            {(history?.rows ?? []).slice(0, 8).map((h) => (
              <li key={h.id}>
                <button type="button" onClick={() => { setQuestion(h.question); void ask(h.question); }}
                  className="sx-focus w-full truncate rounded px-1 py-1 text-left text-[12px] text-muted hover:bg-cream">
                  {h.question} <span className="opacity-70">· {relativeTime(h.at)}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <span className="sx-sr">{running.join(", ")}</span>
    </Drawer>
  );
}

export { X };
