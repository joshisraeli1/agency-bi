import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { getInvoiceGap } from "@/lib/analytics/invoice-gap";

/**
 * Client-by-client breakdown of the HubSpot vs Xero gap for one month. Fetched
 * on demand from the P&L page rather than on load: it calls Xero live, and
 * only the divisions someone is chasing need it.
 */
export async function GET(req: NextRequest) {
  const auth = await requireRole("manager");
  if (auth.error) return auth.error;
  const month = req.nextUrl.searchParams.get("month") ?? "";
  if (!/^\d{4}-\d{2}$/.test(month)) {
    return NextResponse.json({ error: "month must be yyyy-MM" }, { status: 400 });
  }
  try {
    return NextResponse.json(await getInvoiceGap(month));
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not reach Xero";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
