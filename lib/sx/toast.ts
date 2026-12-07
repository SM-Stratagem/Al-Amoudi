"use client";
/** §3.4 toasts: confirmations and failures that need no decision. */
import { create } from "zustand";

export type ToastTone = "success" | "error" | "info";

export interface ToastAction { label: string; onClick: () => void }
export interface Toast {
  id: number;
  tone: ToastTone;
  message: string;
  action?: ToastAction;
}

interface ToastState {
  toasts: Toast[];
  push: (tone: ToastTone, message: string, opts?: { action?: ToastAction; ms?: number }) => number;
  dismiss: (id: number) => void;
}

let nextId = 1;

export const useToastStore = create<ToastState>((set) => ({
  toasts: [],
  push: (tone, message, opts) => {
    const id = nextId++;
    set((s) => ({ toasts: [...s.toasts, { id, tone, message, action: opts?.action }] }));
    const ms = opts?.ms ?? (tone === "error" ? 7000 : 4500);
    if (typeof window !== "undefined") {
      window.setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), ms);
    }
    return id;
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

export const toast = {
  success: (m: string, o?: { action?: ToastAction }) => useToastStore.getState().push("success", m, o),
  error: (m: string, o?: { action?: ToastAction }) => useToastStore.getState().push("error", m, o),
  info: (m: string, o?: { action?: ToastAction }) => useToastStore.getState().push("info", m, o),
};
