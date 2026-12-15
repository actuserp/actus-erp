// In-app named confirmation modal (Dec 15, 2026). Replaces native
// window.confirm, which automated browsers dismiss before a person
// can accept it and which cannot name the items being acted on.
// Usage: const { confirm, confirmModal } = useConfirm();
//   if (!(await confirm({ title, body, confirmLabel }))) return;
// Render {confirmModal} once in the page.
"use client";

import { useCallback, useRef, useState, type ReactNode } from "react";

export type ConfirmRequest = {
  title: string;
  body?: ReactNode;
  items?: string[];
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
};

export function useConfirm() {
  const [request, setRequest] = useState<ConfirmRequest | null>(null);
  const resolveRef = useRef<((ok: boolean) => void) | null>(null);

  const confirm = useCallback((req: ConfirmRequest) => {
    return new Promise<boolean>((resolve) => {
      resolveRef.current = resolve;
      setRequest(req);
    });
  }, []);

  const settle = useCallback((ok: boolean) => {
    setRequest(null);
    resolveRef.current?.(ok);
    resolveRef.current = null;
  }, []);

  const confirmModal = request ? (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={request.title}
      data-confirm-modal
      style={{
        position: "fixed", inset: 0, background: "rgba(17,24,39,0.45)",
        display: "flex", alignItems: "center", justifyContent: "center",
        zIndex: 1000, padding: "1rem",
      }}
      onClick={() => settle(false)}
    >
      <div
        style={{
          background: "#fff", borderRadius: "0.75rem", maxWidth: "34rem",
          width: "100%", maxHeight: "85vh", overflowY: "auto",
          padding: "1.25rem", boxShadow: "0 20px 50px rgba(0,0,0,0.25)",
          fontFamily: "system-ui, -apple-system, 'Segoe UI', sans-serif",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 style={{ margin: "0 0 0.5rem", fontSize: "1.125rem" }}>{request.title}</h2>
        {request.body ? <div style={{ color: "#374151", fontSize: "0.9375rem" }}>{request.body}</div> : null}
        {request.items && request.items.length ? (
          <ul style={{ margin: "0.75rem 0", paddingLeft: "1.25rem", color: "#374151", fontSize: "0.875rem" }}>
            {request.items.map((item, i) => (
              <li key={i} style={{ marginBottom: "0.25rem" }}>{item}</li>
            ))}
          </ul>
        ) : null}
        <div style={{ display: "flex", gap: "0.5rem", justifyContent: "flex-end", marginTop: "1rem" }}>
          <button
            type="button"
            onClick={() => settle(false)}
            style={{ padding: "0.5rem 1rem", borderRadius: "0.5rem", border: "1px solid #d1d5db", background: "#fff", cursor: "pointer" }}
          >
            {request.cancelLabel ?? "Cancel"}
          </button>
          <button
            type="button"
            autoFocus
            data-confirm-accept
            onClick={() => settle(true)}
            style={{
              padding: "0.5rem 1rem", borderRadius: "0.5rem", border: "none", cursor: "pointer",
              background: request.danger ? "#b91c1c" : "#16685a", color: "#fff", fontWeight: 600,
            }}
          >
            {request.confirmLabel ?? "Confirm"}
          </button>
        </div>
      </div>
    </div>
  ) : null;

  return { confirm, confirmModal };
}
