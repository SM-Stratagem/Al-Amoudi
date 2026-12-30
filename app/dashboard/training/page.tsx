"use client";
import * as React from "react";
import { GraduationCap, Pencil, Play } from "lucide-react";
import {
  Button, Card, EmptyState, ErrorState, Modal, SearchBox, Section, Skeleton, TextField, buttonClass,
} from "@/components/sx";
import { PageShell } from "@/components/dashboard/PageShell";
import { useSx, mutateSx } from "@/lib/sx/hooks";
import { errorMessage, sxSend } from "@/lib/sx/api";
import { toast } from "@/lib/sx/toast";
import { useParams } from "@/lib/sx/page";

interface Topic { key: string; section: string; title: string; covers: string; href?: string; url: string | null }

/* Everyone signed in: each person sees the videos for what they can open. */
export default function TrainingPage() {
  const { values, set } = useParams(["q"]);
  const { data, loading, error, refresh } = useSx<{ rows: Topic[]; ready: number; canEdit: boolean }>("training/videos");
  const [editing, setEditing] = React.useState<Topic | null>(null);

  const needle = (values.q ?? "").trim().toLowerCase();
  const bySection = React.useMemo(() => {
    const m = new Map<string, Topic[]>();
    for (const t of data?.rows ?? []) {
      if (needle && !`${t.title} ${t.covers}`.toLowerCase().includes(needle)) continue;
      m.set(t.section, [...(m.get(t.section) ?? []), t]);
    }
    return m;
  }, [data?.rows, needle]);

  return (
    <PageShell
      title="Training"
      section="Home"
      subtitle={data ? `${data.ready} of ${data.rows.length} videos ready` : "A short video for every part of the app."}
      explain={
        <>
          Each part of the app has its own short video showing how to use it. You see the ones for the
          pages you can open. A video marked <strong>Coming soon</strong> has not been recorded yet.
        </>
      }
      noInsights
    >
      <div className="sx-card mb-4 p-3">
        <SearchBox defaultValue={values.q} onSearch={(v) => set({ q: v })}
          placeholder="Search the videos" label="Search the training videos" />
      </div>

      {loading && <Skeleton className="h-64 rounded-xl" />}

      {error && !data && <Card><ErrorState message={error} onRetry={refresh} /></Card>}

      {!loading && !error && bySection.size === 0 && (
        <Card>
          <EmptyState icon={GraduationCap} title="No video matches that"
            description="Try a shorter search, or clear it to see every video." />
        </Card>
      )}

      {[...bySection.entries()].map(([section, topics]) => (
        <Section key={section} title={section} className="mb-6">
          <div className="grid gap-3 lg:grid-cols-2">
            {topics.map((t) => (
              <Card key={t.key}>
                <h3 className="text-[15px] font-semibold">{t.title}</h3>
                <p className="mt-1.5 text-[13px] leading-relaxed">{t.covers}</p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {t.url
                    ? <a href={t.url} target="_blank" rel="noopener noreferrer" className={buttonClass("primary", "sm")}>
                        <Play size={15} strokeWidth={1.9} aria-hidden="true" />Watch
                      </a>
                    : <span className="sx-chip bg-cream text-muted">Coming soon</span>}
                  {t.href && <Button size="sm" href={t.href}>Open the page</Button>}
                  {data?.canEdit && (
                    <Button size="sm" icon={Pencil} onClick={() => setEditing(t)}>{t.url ? "Change the link" : "Add the link"}</Button>
                  )}
                </div>
              </Card>
            ))}
          </div>
        </Section>
      ))}

      <LinkModal topic={editing} onClose={() => setEditing(null)} />
    </PageShell>
  );
}

function LinkModal({ topic, onClose }: { topic: Topic | null; onClose: () => void }) {
  const [url, setUrl] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => { setUrl(topic?.url ?? ""); setError(null); }, [topic]);

  const save = async (value: string) => {
    if (!topic) return;
    setBusy(true); setError(null);
    try {
      const out = await sxSend<{ message: string }>("PUT", "training/video", { key: topic.key, url: value });
      toast.success(out.message);
      mutateSx("training");
      onClose();
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  };

  return (
    <Modal open={topic !== null} onClose={onClose} title={topic?.title ?? "Video"}
      description="Paste the link to the recorded video. It opens in a new tab."
      footer={
        <>
          {topic?.url && <Button variant="danger" disabled={busy} onClick={() => save("")}>Remove the link</Button>}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={() => save(url)}>Save</Button>
        </>
      }>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void save(url); }}>
        <TextField label="Video link" type="url" inputMode="url" placeholder="https://" value={url}
          hint="For example a YouTube (unlisted), Vimeo or Loom link." onChange={(e) => setUrl(e.target.value)} />
        {error && <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{error}</p>}
      </form>
    </Modal>
  );
}
