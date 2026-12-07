"use client";
import * as React from "react";
import { createPortal } from "react-dom";
import { CircleAlert, CircleCheck, Info, X } from "lucide-react";
import { cx } from "./primitives";
import { Button, type ButtonVariant } from "./controls";
import { useToastStore } from "@/lib/sx/toast";
import { errorMessage } from "@/lib/sx/api";

/* ---- native <dialog> gives us focus trap, Escape, inert background ---- */
function useDialog(open: boolean, onClose: () => void) {
  const ref = React.useRef<HTMLDialogElement>(null);
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onCancel = (e: Event) => { e.preventDefault(); onClose(); };
    const onClick = (e: MouseEvent) => { if (e.target === el) onClose(); };
    el.addEventListener("cancel", onCancel);
    el.addEventListener("click", onClick);
    return () => { el.removeEventListener("cancel", onCancel); el.removeEventListener("click", onClick); };
  }, [onClose]);
  return ref;
}

/* ===============================================================  Drawer  */

export function Drawer({
  open, onClose, title, description, footer, wide, children,
}: {
  open: boolean; onClose: () => void; title: string;
  description?: React.ReactNode; footer?: React.ReactNode; wide?: boolean;
  children: React.ReactNode;
}) {
  const ref = useDialog(open, onClose);
  const titleId = React.useId();
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      className="sx-drawer m-0 h-full max-h-full w-full md:ml-auto md:mr-0"
      style={{ width: "100%", maxWidth: "100vw" }}
    >
      <div
        className={cx(
          "sx-drawer-panel ml-auto h-full w-full border-line",
          "max-md:mt-auto max-md:max-h-[92dvh] max-md:rounded-t-2xl max-md:border-t",
          "md:h-screen md:max-h-screen md:border-l",
        )}
        style={{ maxWidth: wide ? "52rem" : "34rem", animation: "sx-slide-up 160ms ease-out" }}
      >
        <header className="flex items-start justify-between gap-3 border-b border-line px-4 py-3">
          <div className="min-w-0">
            <h2 id={titleId} className="text-[17px] font-semibold tracking-[-0.2px]">{title}</h2>
            {description && <p className="mt-0.5 text-[12px] text-muted">{description}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close"
            className="sx-focus flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-cream md:h-9 md:w-9">
            <X size={17} strokeWidth={2} aria-hidden="true" />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">{children}</div>
        {footer && (
          <footer className="flex flex-col gap-2 border-t border-line px-4 py-3 max-md:pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:flex-row md:justify-end">
            {footer}
          </footer>
        )}
      </div>
    </dialog>
  );
}

/* ================================================================  Modal  */

export function Modal({
  open, onClose, title, description, footer, children, size = "md",
}: {
  open: boolean; onClose: () => void; title: string;
  description?: React.ReactNode; footer?: React.ReactNode;
  children: React.ReactNode; size?: "sm" | "md" | "lg";
}) {
  const ref = useDialog(open, onClose);
  const titleId = React.useId();
  const width = size === "sm" ? "24rem" : size === "lg" ? "44rem" : "32rem";
  return (
    <dialog ref={ref} aria-labelledby={titleId} className="sx-modal m-auto w-full px-3">
      <div className="sx-card mx-auto flex max-h-[88dvh] w-full flex-col"
        style={{ maxWidth: width, animation: "sx-pop-in 140ms ease-out" }}>
        <header className="flex items-start justify-between gap-3 border-b border-line px-4 py-3">
          <div className="min-w-0">
            <h2 id={titleId} className="text-[17px] font-semibold tracking-[-0.2px]">{title}</h2>
            {description && <p className="mt-0.5 text-[12px] text-muted">{description}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close"
            className="sx-focus flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-cream md:h-9 md:w-9">
            <X size={17} strokeWidth={2} aria-hidden="true" />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">{children}</div>
        {footer && (
          <footer className="flex flex-col-reverse gap-2 border-t border-line px-4 py-3 md:flex-row md:justify-end">
            {footer}
          </footer>
        )}
      </div>
    </dialog>
  );
}

/* ========================================================  ConfirmDialog  */

export function ConfirmDialog({
  open, onClose, title, message, confirmLabel, tone = "default", onConfirm,
}: {
  open: boolean; onClose: () => void; title: string; message: React.ReactNode;
  confirmLabel: string; tone?: "default" | "danger";
  onConfirm: () => void | Promise<void>;
}) {
  const [busy, setBusy] = React.useState(false);
  const [failure, setFailure] = React.useState<string | null>(null);

  React.useEffect(() => { if (open) { setFailure(null); setBusy(false); } }, [open]);

  const run = async () => {
    setBusy(true); setFailure(null);
    try { await onConfirm(); onClose(); }
    catch (e) { setFailure(errorMessage(e)); }
    finally { setBusy(false); }
  };

  return (
    <Modal
      open={open} onClose={busy ? () => {} : onClose} title={title} size="sm"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant={tone === "danger" ? "danger" : "primary"} loading={busy} onClick={run}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="text-[13px] leading-relaxed">{message}</div>
      {failure && (
        <p role="alert" className="mt-3 rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{failure}</p>
      )}
    </Modal>
  );
}

/** For the genuinely destructive: the button stays disabled until the word is typed. */
export function ConfirmTextDialog({
  open, onClose, title, message, confirmLabel, word = "DELETE", onConfirm,
}: {
  open: boolean; onClose: () => void; title: string; message: React.ReactNode;
  confirmLabel: string; word?: string; onConfirm: () => void | Promise<void>;
}) {
  const [typed, setTyped] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [failure, setFailure] = React.useState<string | null>(null);
  const id = React.useId();
  React.useEffect(() => { if (open) { setTyped(""); setFailure(null); setBusy(false); } }, [open]);
  const matches = typed.trim().toUpperCase() === word.toUpperCase();

  const run = async () => {
    setBusy(true); setFailure(null);
    try { await onConfirm(); onClose(); }
    catch (e) { setFailure(errorMessage(e)); }
    finally { setBusy(false); }
  };

  return (
    <Modal
      open={open} onClose={busy ? () => {} : onClose} title={title} size="sm"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="danger" disabled={!matches} loading={busy} onClick={run}>{confirmLabel}</Button>
        </>
      }
    >
      <div className="text-[13px] leading-relaxed">{message}</div>
      <label htmlFor={id} className="mt-4 mb-1 block text-[12px] font-semibold">
        Type <span className="sx-tabular font-bold">{word}</span> to confirm
      </label>
      <input id={id} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off"
        className="sx-focus min-h-[44px] w-full rounded-lg border border-line-strong bg-surface px-3 text-[13px] md:min-h-[40px]" />
      {failure && (
        <p role="alert" className="mt-3 rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{failure}</p>
      )}
    </Modal>
  );
}

/* ============================================================  ToastHost  */

const TOAST_UI = {
  success: { icon: CircleCheck, cls: "border-good bg-good-soft text-good-ink" },
  error: { icon: CircleAlert, cls: "border-bad bg-bad-soft text-bad-ink" },
  info: { icon: Info, cls: "border-info bg-info-soft text-info-ink" },
} as const;

export function ToastHost() {
  const toasts = useToastStore((s) => s.toasts);
  const dismiss = useToastStore((s) => s.dismiss);
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => setMounted(true), []);
  if (!mounted) return null;

  return createPortal(
    <div className="sx-toasts" popover="manual" ref={(el) => { try { el?.showPopover?.(); } catch { /* popover unsupported */ } }}>
      <ol aria-live="polite" aria-label="Notifications" className="flex flex-col gap-2">
        {toasts.map((t) => {
          const ui = TOAST_UI[t.tone];
          const Icon = ui.icon;
          return (
            <li key={t.id}
              className={cx("flex items-start gap-2 rounded-xl border px-3 py-2.5 shadow-pop", ui.cls)}
              style={{ animation: "sx-slide-in 150ms ease-out" }}>
              <Icon size={16} strokeWidth={2} aria-hidden="true" className="mt-0.5 shrink-0" />
              <span className="min-w-0 flex-1 text-[13px] font-medium">{t.message}</span>
              {t.action && (
                <button type="button" onClick={() => { t.action!.onClick(); dismiss(t.id); }}
                  className="sx-focus shrink-0 rounded text-[13px] font-semibold underline">{t.action.label}</button>
              )}
              <button type="button" onClick={() => dismiss(t.id)} aria-label="Dismiss"
                className="sx-focus sx-tap -mr-1 shrink-0 rounded p-1 opacity-70 hover:opacity-100">
                <X size={14} strokeWidth={2.2} aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ol>
    </div>,
    document.body,
  );
}

export type { ButtonVariant };
