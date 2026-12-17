"use client";
import * as React from "react";
import { BookOpen } from "lucide-react";
import {
  ErrorState, Card, EmptyState, RequirePermission, SearchBox, Section, Skeleton, cx,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx } from "@/lib/sx/hooks";
import { useParams } from "@/lib/sx/page";
import { HELP_PERMS } from "@/lib/nav";

interface Term { key: string; term: string; group: string; meaning: string; example: string; whereSeen: string }

export default function HelpPage() {
  /* Staff and HR see a `?` on every page too, so they can open the words. */
  return <RequirePermission anyOf={HELP_PERMS}><Inner /></RequirePermission>;
}

function Inner() {
  const { values, set } = useParams(["q", "term"]);
  const { data, loading, error, refresh } = useSx<{ rows: Term[]; total: number; groups: string[] }>("glossary", { q: values.q });

  const byGroup = React.useMemo(() => {
    const m = new Map<string, Term[]>();
    for (const t of data?.rows ?? []) {
      const list = m.get(t.group) ?? [];
      list.push(t);
      m.set(t.group, list);
    }
    return m;
  }, [data?.rows]);

  React.useEffect(() => {
    if (!values.term) return;
    const el = document.getElementById(`term-${values.term}`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [values.term, data?.rows]);

  return (
    <PageShell
      title="What the words mean"
      section="Home"
      subtitle="Every term this product uses, in plain words, with an example."
      explain={
        <>
          Every <strong>?</strong> in the app links here. If a word on a page is not
          explained to your satisfaction, it belongs on this list — say so and it will be added.
        </>
      }
      noInsights
    >
      <div className="sx-card mb-4 p-3">
        <SearchBox defaultValue={values.q} onSearch={(v) => set({ q: v })}
          placeholder="Search for a word" label="Search the glossary" />
      </div>

      {loading && <Skeleton className="h-64 rounded-xl" />}

      {error && !data && <Card><ErrorState message={error} onRetry={refresh} /></Card>}

      {!loading && !error && (data?.rows ?? []).length === 0 && (
        <Card>
          <EmptyState icon={BookOpen} title="No word matches that"
            description="Try a shorter search, or clear it to see every word." />
        </Card>
      )}

      {[...byGroup.entries()].map(([group, terms]) => (
        <Section key={group} title={group} className="mb-6">
          <div className="grid gap-3 lg:grid-cols-2">
            {terms.map((t) => (
              <Card key={t.key} id={`term-${t.key}`}
                className={cx(values.term === t.key && "border-primary ring-1 ring-[var(--primary)]")}>
                <h3 className="text-[15px] font-semibold">{t.term}</h3>
                <p className="mt-1.5 text-[13px] leading-relaxed">{t.meaning}</p>
                <p className="mt-2 rounded-lg bg-cream px-3 py-2 text-[12px]">
                  <span className="font-semibold">For example: </span>{t.example}
                </p>
                <p className="mt-2 text-[12px] text-muted">You see it on: {t.whereSeen}</p>
              </Card>
            ))}
          </div>
        </Section>
      ))}
    </PageShell>
  );
}
