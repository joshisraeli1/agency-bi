import { db } from "@/lib/db";
import { foldUpsells, isUpsell, isOneOff } from "./upsells";
import { getExcludedClientIds } from "./excluded-clients";
import { getDownsellResolution, DOWNSELL_DEAL_SELECT, windowKeys } from "./downsells";

export const DIVISION_GOALS_PROVIDER = "division_goals";

// Monthly revenue goals per package/division (editable in-app)
export const DEFAULT_DIVISION_GOALS: Record<string, number> = {
  "Content Delivery Paid": 400_000,
  "Social Media Management": 100_000,
  "Ads Management": 100_000,
};

export async function getDivisionGoals(): Promise<Record<string, number>> {
  const row = await db.integrationConfig.findUnique({ where: { provider: DIVISION_GOALS_PROVIDER } });
  const goals = { ...DEFAULT_DIVISION_GOALS };
  if (row?.configJson && row.configJson !== "{}") {
    try {
      const g = JSON.parse(row.configJson) as Record<string, unknown>;
      for (const k of Object.keys(goals)) {
        if (typeof g[k] === "number" && (g[k] as number) > 0) goals[k] = g[k] as number;
      }
    } catch {
      // defaults
    }
  }
  return goals;
}

export interface PackageDeal {
  name: string;
  revenue: number; // monthly ex-GST
}

export interface PackageTypeRow {
  packageType: string;
  count: number;
  revenue: number; // monthly, ex-GST
  deals: PackageDeal[]; // deals under this package type (for drill-down)
}

export interface ActiveRevenueSnapshot {
  dealCount: number;
  monthlyRevenueIncGst: number; // sum of closed-won deal Amount (inc-GST) — matches HubSpot
  monthlyRevenueExGst: number; // sum of closed-won deal ex-GST property
  byPackageType: PackageTypeRow[];
}

export interface RevenueCompositionRow {
  packageType: string;
  total: number;
  existing: number;
  newRevenue: number;
  upsell: number;
  newDeals: { name: string; revenue: number; month: string }[];
  upsellDeals: { name: string; revenue: number }[];
}

export interface RevenueCompositionMonth {
  month: string; // yyyy-MM
  rows: RevenueCompositionRow[];
}

/**
 * Composition of each package type's closed-won revenue (ex-GST) split into
 * established base vs new deals won in a given month vs upsells (expansion),
 * computed for every month that has new activity (plus the current month). The
 * consumer picks a month via a toggle: "new" = deals whose start month equals
 * the selected month, "existing" = the rest of the recurring book, "upsell" =
 * expansion (constant across months). One-off / ad-hoc deals are excluded.
 * Totals equal the current book regardless of the selected month. Newest first.
 */
export async function getRevenueComposition(): Promise<{ byMonth: RevenueCompositionMonth[] }> {
  const [excludedIds, deals, downsells] = await Promise.all([
    getExcludedClientIds(),
    db.hubspotDeal.findMany({
      where: { stage: "closed_won" },
      select: { id: true, clientId: true, name: true, contentPackageType: true, packageDescription: true, contractTerms: true, amount: true, amountExGst: true, startDate: true, closeDate: true },
    }),
    getDownsellResolution(),
  ]);

  const monthOf = (d: Date | null | undefined): string | null =>
    d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}` : null;
  // Ad-hoc shoots etc. are one-time work — treat as non-recurring even when
  // they're mistagged "Upsell" in HubSpot.
  const isAdHoc = (name: string) => /ad[\s-]?hoc/i.test(name);

  // First pass: keep only recurring deals, tag each with pkg, ex-GST, upsell,
  // and its start month. Collect the set of months that have new activity.
  type Tagged = { pkg: string; name: string; ex: number; month: string; upsell: boolean; downsell: boolean };
  const tagged: Tagged[] = [];
  const monthsSet = new Set<string>();
  const now = new Date();
  monthsSet.add(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`);

  for (const d of deals) {
    if (d.clientId && excludedIds.has(d.clientId)) continue;
    if (isOneOff(d) || isAdHoc(d.name)) continue;
    if (downsells.heldOutIds.has(d.id)) continue;
    const ex = d.amountExGst ?? 0;
    if (ex <= 0) continue;
    const pkg = classifyPackageType(d.contentPackageType);
    const month = monthOf(d.startDate ?? d.closeDate) ?? "";
    const upsell = isUpsell(d);
    // A downsell replacement continues existing revenue — it must never open a
    // "new revenue" month or land in the upsell (expansion) bucket.
    const downsell = downsells.successorIds.has(d.id);
    if (!upsell && !downsell && month) monthsSet.add(month);
    tagged.push({ pkg, name: d.name, ex, month, upsell, downsell });
  }

  const order = ["Content Delivery Paid", "Social Media Management", "Ads Management"];
  const monthList = Array.from(monthsSet).filter(Boolean).sort().reverse(); // newest first

  const byMonth: RevenueCompositionMonth[] = monthList.map((selMonth) => {
    const byPkg = new Map<string, RevenueCompositionRow>();
    for (const t of tagged) {
      const row = byPkg.get(t.pkg) ?? { packageType: t.pkg, total: 0, existing: 0, newRevenue: 0, upsell: 0, newDeals: [], upsellDeals: [] };
      row.total += t.ex;
      if (t.upsell) {
        row.upsell += t.ex;
        row.upsellDeals.push({ name: t.name, revenue: Math.round(t.ex) });
      } else if (t.downsell) {
        row.existing += t.ex;
      } else if (t.month === selMonth) {
        row.newRevenue += t.ex;
        row.newDeals.push({ name: t.name, revenue: Math.round(t.ex), month: t.month });
      } else {
        row.existing += t.ex;
      }
      byPkg.set(t.pkg, row);
    }
    const rows = Array.from(byPkg.values())
      .map((r) => ({
        ...r,
        total: Math.round(r.total),
        existing: Math.round(r.existing),
        newRevenue: Math.round(r.newRevenue),
        upsell: Math.round(r.upsell),
        newDeals: r.newDeals.sort((a, b) => b.revenue - a.revenue),
        upsellDeals: r.upsellDeals.sort((a, b) => b.revenue - a.revenue),
      }))
      .sort((a, b) => order.indexOf(a.packageType) - order.indexOf(b.packageType));
    return { month: selMonth, rows };
  });

  return { byMonth };
}

/**
 * Average tenure (in months) of the agency's currently-active clients — how
 * long each active client has been with us, from their earliest active deal's
 * start date to now, averaged across clients (deduped by client, so a client
 * with several deals counts once). Excludes excluded clients.
 */
export async function getAvgClientTenureMonths(): Promise<{ months: number; clientCount: number }> {
  const [excludedIds, deals, downsells] = await Promise.all([
    getExcludedClientIds(),
    // Widened beyond `stage: "closed_won"` so a downsell predecessor (stage
    // "churned") is visible — its ORIGINAL start date is what the chain's
    // lifecycle start walks back to via `lifecycleStartByDeal`.
    db.hubspotDeal.findMany({
      where: { OR: [{ stage: "closed_won" }, { churnDate: { not: null } }] },
      select: DOWNSELL_DEAL_SELECT,
    }),
    getDownsellResolution(),
  ]);
  const now = new Date();
  const curKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;

  // Earliest active-deal start per client (fall back to deal id when a deal
  // has no linked client and isn't part of a downsell chain). A downsell
  // replacement arrives with clientId = null (Client.hubspotDealId is unique
  // and still points at the deal it replaced) — without inheriting the
  // predecessor's clientId here, it keys as its own pseudo-client starting at
  // the handover month, resetting that client's tenure to 0 AND double-
  // counting it as an extra client. Held-out (unpaired) downsells are
  // excluded everywhere until their HubSpot data is complete.
  const startByClient = new Map<string, Date>();
  for (const d of deals) {
    if (d.clientId && excludedIds.has(d.clientId)) continue;
    if (downsells.heldOutIds.has(d.id)) continue;
    const { startKey, churnKey } = windowKeys(d, downsells);
    if (!startKey) continue;
    const active = curKey >= startKey && (!churnKey || curKey < churnKey);
    if (!active) continue;
    const clientId = d.clientId ?? downsells.inheritedClientId.get(d.id) ?? null;
    const key = clientId ?? `deal:${d.id}`;
    const start = downsells.lifecycleStartByDeal.get(d.id) ?? d.startDate ?? d.closeDate;
    if (!start) continue;
    const existing = startByClient.get(key);
    if (!existing || start < existing) startByClient.set(key, start);
  }

  const tenures = Array.from(startByClient.values()).map(
    (start) => (now.getFullYear() - start.getFullYear()) * 12 + (now.getMonth() - start.getMonth())
  );
  const clientCount = tenures.length;
  const months = clientCount > 0 ? Math.round((tenures.reduce((s, t) => s + t, 0) / clientCount) * 10) / 10 : 0;
  return { months, clientCount };
}

/**
 * Revenue (ex-GST) by package type for deals ACTIVE in a given month, using the
 * historically-correct deal set — closed-won OR since-churned — so past months
 * aren't understated by survivorship (a client active last July that has since
 * churned still counts for last July). Excludes excluded clients and folds
 * upsells. Powers the "compare to last year" toggle.
 */
export async function getPackageRevenueByMonth(
  monthKey: string
): Promise<{ packageType: string; revenue: number; count: number }[]> {
  const [excludedIds, rawDeals, downsells] = await Promise.all([
    getExcludedClientIds(),
    db.hubspotDeal.findMany({
      where: { OR: [{ stage: "closed_won" }, { churnDate: { not: null } }] },
      select: DOWNSELL_DEAL_SELECT,
    }),
    getDownsellResolution(),
  ]);
  const active = rawDeals.filter((d) => {
    if (d.clientId && excludedIds.has(d.clientId)) return false;
    if (downsells.heldOutIds.has(d.id)) return false;
    const { startKey, churnKey } = windowKeys(d, downsells);
    if (!startKey) return false;
    return monthKey >= startKey && (!churnKey || monthKey < churnKey);
  });
  const deals = foldWithinPackage(active);
  const byPkg = new Map<string, { revenue: number; count: number }>();
  for (const d of deals) {
    const pkg = classifyPackageType(d.contentPackageType);
    const r = byPkg.get(pkg) ?? { revenue: 0, count: 0 };
    r.revenue += d.amountExGst ?? 0;
    r.count += 1;
    byPkg.set(pkg, r);
  }
  return Array.from(byPkg.entries())
    .map(([packageType, r]) => ({ packageType, revenue: Math.round(r.revenue), count: r.count }))
    .sort((a, b) => b.revenue - a.revenue);
}

/**
 * Fold upsells onto a base deal of the SAME package type only.
 *
 * An upsell into a new service line is that line's revenue. Superhero's Meta Ads
 * upsell had no Ads base to join, so a plain fold put its $6,500 on the Content
 * deal and it vanished from the Ads Management bar. Folding per bucket leaves a
 * cross-line upsell standing as its own deal in its own bar; the total is the same.
 */
function foldWithinPackage<T extends Parameters<typeof foldUpsells>[0][number]>(deals: T[]): T[] {
  const byPkg = new Map<string, T[]>();
  for (const d of deals) {
    const pkg = classifyPackageType(d.contentPackageType);
    const arr = byPkg.get(pkg);
    if (arr) arr.push(d);
    else byPkg.set(pkg, [d]);
  }
  return [...byPkg.values()].flatMap((group) => foldUpsells(group).deals);
}

/**
 * Maps raw HubSpot contentPackageType values to the three canonical service-line buckets used
 * across the app (matching HubSpot's Revenue by Package Type grouping). One-off / null /
 * unrecognized types all fall into "Content Delivery Paid".
 */
export function classifyPackageType(raw: string | null | undefined): string {
  const p = (raw || "").toLowerCase().trim();
  if (p === "social media" || p === "social media management") return "Social Media Management";
  if (p === "meta ads" || p === "ads management") return "Ads Management";
  if (p === "social and ads management") return "Ads Management"; // lean to Ads for the bar; split shown elsewhere
  return "Content Delivery Paid";
}

/**
 * Current snapshot of closed-won HubSpot deals — mirrors HubSpot's "Revenue Summary" +
 * "Revenue by Package Type". Source of truth is the deal-level amounts (matching HubSpot
 * exactly), NOT a flat GST multiplier:
 *   - inc-GST = sum of each deal's Amount property (`amount`)
 *   - ex-GST  = sum of each deal's ex-GST property (`amountExGst`)
 * Counts every closed-won deal in the pipeline (HubSpot's closed-won total).
 */
export async function getActiveRevenueSnapshot(): Promise<ActiveRevenueSnapshot> {
  const [rawDeals, downsells] = await Promise.all([
    db.hubspotDeal.findMany({
      where: { stage: "closed_won" },
      select: { id: true, name: true, stage: true, amount: true, amountExGst: true, contentPackageType: true, packageDescription: true, churnDate: true, startDate: true, closeDate: true },
    }),
    getDownsellResolution(),
  ]);
  // The closed-won book, matching HubSpot's "Revenue by Package Type" view.
  //
  // A deal whose churn date has PASSED is dropped. This used to ignore churn
  // dates entirely, on the reasoning that churn belongs on the time series
  // rather than the headline — but that left revenue in the headline after it
  // had ended, and put the tile above every chart on the same page. Superhero's
  // downsell churned on 18 November and was still carrying $7,600 two days
  // later.
  //
  // A FUTURE churn date still counts: a deal with a known end date is current
  // revenue until that date arrives.
  const now = new Date();
  //
  // A deal that is closed won but hasn't STARTED yet still counts: signed
  // revenue belongs in the headline (Josh's call, Dec 2026). The monthly
  // charts still place it in its start month, so the tile can sit above the
  // current month's bar while upcoming deals are waiting to begin.
  const live = rawDeals.filter(
    (d) =>
      !downsells.heldOutIds.has(d.id) &&
      !(d.churnDate && d.churnDate <= now)
  );
  // Fold upsells onto their base deal — an upsell is extra revenue for an
  // existing company, not a separate deal in the count / package breakdown.
  // Only within a package type, though: see foldWithinPackage.
  const deals = foldWithinPackage(live);

  const byPkg = new Map<string, { count: number; revenue: number; deals: PackageDeal[] }>();
  let totalInc = 0;
  let totalEx = 0;
  for (const d of deals) {
    const inc = d.amount ?? 0;
    const ex = d.amountExGst ?? 0;
    totalInc += inc;
    totalEx += ex;
    const pkg = classifyPackageType(d.contentPackageType);
    const row = byPkg.get(pkg) ?? { count: 0, revenue: 0, deals: [] };
    row.count++;
    row.revenue += ex;
    row.deals.push({ name: d.name, revenue: Math.round(ex) });
    byPkg.set(pkg, row);
  }

  const byPackageType = Array.from(byPkg.entries())
    .map(([packageType, r]) => ({
      packageType,
      count: r.count,
      revenue: Math.round(r.revenue),
      deals: r.deals.sort((a, b) => b.revenue - a.revenue),
    }))
    .sort((a, b) => b.revenue - a.revenue);

  return {
    dealCount: deals.length,
    monthlyRevenueIncGst: Math.round(totalInc),
    monthlyRevenueExGst: Math.round(totalEx),
    byPackageType,
  };
}
