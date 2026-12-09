import type { Metadata } from "next";
import "./crm.css";

export const metadata: Metadata = {
  title: "Actus ERP",
  description: "The Actus workspace: CRM, projects, and every module, running locally on your computer.",
};

export default function CrmLayout({ children }: { children: React.ReactNode }) {
  return children;
}
