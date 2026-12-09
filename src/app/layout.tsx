import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Actus · Open-source, AI-first ERP for small businesses",
  description:
    "Actus is an open-source, AI-first ERP for small businesses. Join the waitlist for the 100-day build in public starting January 2027.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
