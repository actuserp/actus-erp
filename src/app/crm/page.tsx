import { redirect } from "next/navigation";

// The workspace moved to /erp. Keep the old address working.
export default function CrmRedirect() {
  redirect("/erp");
}
