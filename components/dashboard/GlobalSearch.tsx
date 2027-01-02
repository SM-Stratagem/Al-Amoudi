"use client";
/* The search box in the top bar. Pages come from the menu this person
   already sees; parts, customers, suppliers and people come from GET search,
   which asks each list route as them. Ctrl-K or ⌘K opens it anywhere. */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";
import { ErrorState, Modal, SearchBox, Skeleton } from "@/components/sx";
import { useAccess } from "@/lib/sx/me";
import { useSx } from "@/lib/sx/hooks";
import { TAB_GROUPS, visibleNav, visibleTabs } from "@/lib/nav";

interface Hit { title: string; detail: string | null; href: string }
interface Group { key: string; label: string; total: number; hits: Hit[] }

export function GlobalSearch() {
  const { me } = useAccess();
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [term, setTerm] = React.useState("");
  /* The box keeps its own text; a new key on each opening starts it empty. */
  const [opened, setOpened] = React.useState(0);
  const [mac, setMac] = React.useState(false);
  const box = React.useRef<HTMLFormElement>(null);

  /* A search dialog is for typing: the box gets the focus, not Close. */
  React.useEffect(() => {
    if (!open) return;
    const id = requestAnimationFrame(() => box.current?.querySelector("input")?.focus());
    return () => cancelAnimationFrame(id);
  }, [open]);

  React.useEffect(() => {
    setMac(/Mac|iPhone|iPad/.test(navigator.platform));
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setOpen(true); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  /* Every page this person can open, named the way the menu names it. */
  const pages = React.useMemo(() => {
    const perms = me?.permissions ?? [];
    const out: Hit[] = [];
    for (const s of visibleNav({ permissions: perms, employeeLinked: me?.employeeLinked, off: me?.featuresOff })) {
      for (const item of s.items) {
        const tabs = item.tabs ? visibleTabs(item.tabs, perms, me?.featuresOff) : [];
        if (tabs.length > 1) {
          for (const t of tabs) out.push({ title: t.label, detail: TAB_GROUPS[item.tabs!]?.label ?? item.label, href: t.href });
        } else {
          out.push({ title: item.label, detail: s.label, href: item.href });
        }
      }
    }
    return out;
  }, [me?.permissions, me?.employeeLinked, me?.featuresOff]);

  const needle = term.trim().toLowerCase();
  const pageHits = needle
    ? pages.filter((p) => `${p.title} ${p.detail ?? ""}`.toLowerCase().includes(needle)).slice(0, 6)
    : [];
  const { data, error, refresh } = useSx<{ term: string; groups: Group[] }>(open && needle.length >= 2 ? "search" : null, { q: needle });
  /* Only results for what is in the box now: an earlier answer is not shown, or opened by Enter. */
  const current = needle.length >= 2 && data?.term.toLowerCase() === needle;
  const waiting = needle.length >= 2 && !current && !error;
  /* Somebody who may open none of the lists searches pages only; that is not a failure. */
  const failed = needle.length >= 2 && error && error.code !== "forbidden";
  const groups: Group[] = [
    ...(pageHits.length ? [{ key: "pages", label: "Pages", total: pageHits.length, hits: pageHits }] : []),
    ...(current ? data?.groups ?? [] : []),
  ];

  const close = () => { setOpen(false); setTerm(""); setOpened((n) => n + 1); };
  const go = (href: string) => { close(); router.push(href); };

  return (
    <>
      <button
        type="button"
        aria-label={`Search, ${mac ? "Command" : "Control"} K`}
        onClick={() => setOpen(true)}
        className="sx-focus flex h-11 items-center gap-2 rounded-lg px-2.5 text-ink hover:bg-cream"
      >
        <Search size={18} strokeWidth={1.8} aria-hidden="true" />
        <span className="hidden text-[13px] text-muted lg:inline">Search</span>
        <kbd className="hidden rounded border border-line px-1.5 py-0.5 text-[11px] text-muted lg:inline">{mac ? "⌘K" : "Ctrl K"}</kbd>
      </button>
      <Modal open={open} onClose={close} title="Search" description="Pages, parts, customers, suppliers and people you can see.">
        {/* SearchBox stops Enter from submitting, so the first result opens from here. */}
        <form ref={box} onSubmit={(e) => e.preventDefault()}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            const typed = (e.target as HTMLInputElement).value.trim().toLowerCase();
            if (typed !== needle || waiting) return;
            const first = groups[0]?.hits[0];
            if (first) go(first.href);
          }}>
          <SearchBox key={opened} onSearch={setTerm} delay={200} placeholder="Type a name, a code or a page" label="Search everything" />
        </form>
        <div className="mt-3 max-h-[55vh] overflow-y-auto" aria-live="polite">
          {needle.length === 0 ? (
            <p className="px-1 py-4 text-[13px] text-muted">Start typing. Press Enter to open the first result.</p>
          ) : (
            <>
              {groups.map((g) => (
                <section key={g.key} className="mb-3">
                  <h3 className="px-1 pb-1 text-[11px] font-bold uppercase tracking-wide text-muted">{g.label}</h3>
                  <ul className="divide-y divide-line rounded-lg border border-line">
                    {g.hits.map((h) => (
                      <li key={h.href}>
                        <Link href={h.href} onClick={close} className="sx-focus block px-3 py-2 hover:bg-cream">
                          <span className="block text-[13px]">{h.title}</span>
                          {h.detail && <span className="block text-[12px] text-muted">{h.detail}</span>}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
              {failed && <ErrorState compact title="The search did not finish" message={error} onRetry={() => void refresh()} />}
              {waiting && !failed && <Skeleton className="h-16 rounded-lg" />}
              {groups.length === 0 && !waiting && !failed && (
                <p className="px-1 py-4 text-[13px] text-muted">
                  {needle.length < 2 ? "Type one more letter to search parts, customers, suppliers and people." : `Nothing you can see matches \u201c${term.trim()}\u201d.`}
                </p>
              )}
            </>
          )}
        </div>
      </Modal>
    </>
  );
}
