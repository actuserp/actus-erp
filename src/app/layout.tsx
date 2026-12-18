import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Actus · Open-source, AI-first ERP for small businesses",
  description:
    "Actus is an open-source, AI-first ERP for small and mid-size businesses, customizable for any business or vertical. Map your processes, find the constraint, and run CRM, projects, accounting, and your website in one system.",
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
