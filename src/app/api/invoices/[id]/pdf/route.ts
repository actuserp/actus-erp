// Download an invoice as a PDF (Dec 11, 2026, Batch 4). Session
// gated like the proposal routes: the PDF names the customer and the
// amounts owed. The file downloads as INV-2214.pdf (the invoice
// number when one exists). There is no email path: Actus has no email
// provider in v1, so the invoice panel tells the user to download the
// PDF and send it themselves.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { buildInvoicePdf, loadInvoicePdfData } from "@/lib/invoice-pdf";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const { id } = await params;
  const db = getDb();
  const data = await loadInvoicePdfData(db, id);
  if (!data) return authJson({ error: "That invoice could not be found." }, 404);
  const bytes = await buildInvoicePdf(data);
  const filename = (data.number || data.invoiceId).replace(/[^A-Za-z0-9._-]+/g, "_") + ".pdf";
  return new Response(Buffer.from(bytes), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
