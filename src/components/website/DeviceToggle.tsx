"use client";
// Elementor-style device preview toggle (Dec 15, 2026): Desktop 1280,
// Tablet 768, Mobile 375. Same widths as the page editor viewports.
import type { ReactNode } from "react";

export const DEVICES = [
  { id: "desktop", label: "Desktop", width: 1280 },
  { id: "tablet", label: "Tablet", width: 768 },
  { id: "mobile", label: "Mobile", width: 375 },
] as const;
export type DeviceId = (typeof DEVICES)[number]["id"];

export function DeviceToggle(props: { device: DeviceId; onChange: (d: DeviceId) => void; children?: ReactNode }) {
  const active = DEVICES.find((d) => d.id === props.device) ?? DEVICES[0];
  return (
    <div>
      <div role="tablist" aria-label="Device preview" style={{ display: "flex", gap: 8, marginBottom: 12 }}>
        {DEVICES.map((d) => (
          <button key={d.id} type="button" role="tab" aria-selected={d.id === props.device}
            onClick={() => props.onChange(d.id)}
            style={{ fontWeight: d.id === props.device ? 700 : 400 }}>
            {d.label} {d.width}
          </button>
        ))}
        <span style={{ alignSelf: "center", opacity: 0.75 }}>
          {active.label} preview, {active.width}px
          {props.device !== "desktop" ? " · overrides cascade from desktop" : ""}
        </span>
      </div>
      <div style={{ width: "100%", overflowX: "auto", border: "1px solid #e5e7eb", borderRadius: 8 }}>
        <div style={{ width: active.width, maxWidth: "none", margin: "0 auto", transition: "width 200ms" }}>
          {props.children}
        </div>
      </div>
    </div>
  );
}
