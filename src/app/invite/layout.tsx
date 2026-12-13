import type { Metadata } from "next";
import type { ReactNode } from "react";

// Invite links carry a single use token in the path. Keep search
// engines away from the page and keep the full link out of
// referrer headers on outbound clicks.
export const metadata: Metadata = {
  title: "Team invite",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function InviteLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
