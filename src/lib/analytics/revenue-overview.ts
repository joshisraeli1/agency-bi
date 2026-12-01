import { db } from "@/lib/db";
import { getMonthRange, formatMonth, getLoadedMonthlyCost } from "@/lib/utils";
import { getExcludedClientIds } from "./excluded-clients";
import { dealDivisionSplit } from "./division-fy";
import { getDownsellResolution, DOWNSELL_DEAL_SELECT, windowKeys } from "./downsells";
import { isOneOff } from "./upsells";
import type { RevenueOverview } from "./types";

export async function getRevenueOverview(
  months = 6
): Promise<RevenueOverview> {
  const monthRange = getMonthRange(months);

  const EXCLUDED_DIVISIONS = ["Unassigned", "NA", "Sales", "Overhead"];
  const EXCLUDED_ROLES = ["Director", "BDM"];

  const [excludedIds, financialsRaw, settings, teamMembers, hubspotDeals, downsells] = await Promise.all([
    getExcludedClientIds(),
    db.financialRecord.findMany({
      where: { month: { in: monthRange } },
      // Only the client fields actually used below — avoids hauling the full
      // client row (20+ columns) joined onto every record across the WAN.
      select: {
        clientId: true,
        month: true,
        type: true,
        source: true,
        amount: true,
        client: {
          select: { name: true, status: true, contentPackageType: true },
        },
      },
    }),
    db.appSettings.findFirst(),
    db.teamMember.findMany({
      where: { active: true },
      select: { annualSalary: true, hourlyRate: true, weeklyHours: true, costType: true, division: true, role: true },
    }),
    // Closed-won + churned deals — source of truth for monthly HubSpot MRR
    // (FinancialRecord is double-counted by category drift and misses the
    // current month, so we compute MRR from deal active windows instead).
    db.hubspotDeal.findMany({
      where: { OR: [{ stage: "closed_won" }, { churnDate: { not: null } }] },
      select: { id: true, clientId: true, name: true, amount: true, amountExGst: true, startDate: true, closeDate: true, churnDate: true, contentPackageType: true },
    }),
    getDownsellResolution(),
  ]);

  // HubSpot monthly recurring revenue from deal active windows: a deal counts
  // in every month from its start (startDate, fallback closeDate) up to but not
  // including its churn month. ex-GST = amountExGst, inc-GST = amount.
  const now = new Date();
  const nowKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const hubspotMrrEx: Record<string, number> = {};
  const hubspotMrrInc: Record<string, number> = {};
  for (const m of monthRange) { hubspotMrrEx[m] = 0; hubspotMrrInc[m] = 0; }
  for (const d of hubspotDeals) {
    if (d.clientId && excludedIds.has(d.clientId)) continue;
    if (downsells.heldOutIds.has(d.id)) continue;
    // Handover months keep a downsell pair continuous: the predecessor stops
    // and the successor starts in the same month, whatever the raw dates say.
    const { startKey, churnKey } = windowKeys(d, downsells);
    if (!startKey) continue;
    const ex = d.amountExGst ?? 0;
    const inc = d.amount ?? 0;
    for (const m of monthRange) {
      const live =
        m === nowKey
          ? // The month we're in is measured as at today, the same rule as the
            // headline tile: paying if it has started and its churn date hasn't
            // passed. The whole-month rule below would drop a deal ending on the
            // 18th from all of this month, and count one starting tomorrow.
            m >= startKey &&
            (!churnKey || m <= churnKey) &&
            (d.startDate ?? d.closeDate ?? now) <= now &&
            !(d.churnDate && d.churnDate <= now)
          : m >= startKey && (!churnKey || m < churnKey);
      if (live) {
        hubspotMrrEx[m] += ex;
        hubspotMrrInc[m] += inc;
      }
    }
  }

  // GST divisor: revenue amounts are GST-inclusive, convert to ex-GST
  const gstRate = settings?.gstRate ?? 10;
  const gstDivisor = 1 + gstRate / 100;

  // Calculate monthly team salary cost as overhead (billable members only)
  const billableMembers = teamMembers.filter((m) => {
    const div = m.division || "Unassigned";
    const role = m.role || "";
    return !EXCLUDED_DIVISIONS.includes(div) && !EXCLUDED_ROLES.includes(role);
  });

  let monthlyTeamCost = 0;
  for (const member of billableMembers) {
    monthlyTeamCost += getLoadedMonthlyCost(member);
  }

  // Filter out excluded clients (prospects + legacy)
  const financials = financialsRaw.filter((f) => !excludedIds.has(f.clientId));

  const marginWarning = settings?.marginWarning ?? 20;

  // Totals — revenue from all HubSpot clients (source of truth), ex-GST
  const totalRevenue = financials
    .filter((f) => (f.type === "retainer" || f.type === "project") && f.source === "hubspot")
    .reduce((sum, f) => sum + f.amount, 0);

  const explicitCost = financials
    .filter((f) => f.type === "cost")
    .reduce((sum, f) => sum + f.amount, 0);

  // Total cost = explicit costs from FinancialRecords + team salary overhead for the period
  const totalTeamCostForPeriod = monthlyTeamCost * monthRange.length;
  const totalCost = explicitCost + totalTeamCostForPeriod;

  const totalMargin = totalRevenue - totalCost;
  const avgMarginPercent =
    totalRevenue > 0 ? (totalMargin / totalRevenue) * 100 : 0;

  // Annualized metrics: extrapolate from monthly average
  const monthsWithRevenue = monthRange.filter((month) => {
    return financials.some(
      (f) => f.month === month && (f.type === "retainer" || f.type === "project") && f.source === "hubspot" && f.amount > 0
    );
  }).length;

  const avgMonthlyRevenue = monthsWithRevenue > 0 ? totalRevenue / monthsWithRevenue : 0;
  const avgMonthlyExplicitCost = monthsWithRevenue > 0 ? explicitCost / monthsWithRevenue : 0;
  const avgMonthlyCost = avgMonthlyExplicitCost + monthlyTeamCost;
  const annualizedRevenue = avgMonthlyRevenue * 12;
  const annualizedProfit = (avgMonthlyRevenue - avgMonthlyCost) * 12;

  // Revenue by source (ex-GST)
  const sourceMap = new Map<string, number>();
  for (const f of financials) {
    if (f.type === "retainer" || f.type === "project") {
      const source = f.source || "unknown";
      sourceMap.set(source, (sourceMap.get(source) || 0) + f.amount);
    }
  }
  const revenueBySource = Array.from(sourceMap.entries())
    .map(([source, revenue]) => ({ source, revenue }))
    .sort((a, b) => b.revenue - a.revenue);

  // Monthly trend (includes team salary overhead per month, revenue ex-GST)
  const monthlyTrend = monthRange.map((month) => {
    const monthFinancials = financials.filter((f) => f.month === month);
    // HubSpot MRR from deal active windows (not the double-counted/partial
    // FinancialRecord rows). inc-GST uses the deals' actual Amount, not ×1.1.
    const hubspotRevenue = hubspotMrrEx[month] ?? 0;
    const activeRevenue = hubspotRevenue; // closed-won MRR
    // Xero revenue from ALL records (including synthetic P&L client, unfiltered)
    const xeroRevenue = financialsRaw
      .filter((f) => f.month === month && (f.type === "retainer" || f.type === "project") && f.source === "xero")
      .reduce((s, f) => s + f.amount, 0);
    const rev = hubspotRevenue; // HubSpot is source of truth
    const monthExplicitCost = monthFinancials
      .filter((f) => f.type === "cost")
      .reduce((s, f) => s + f.amount, 0);
    const cost = monthExplicitCost + monthlyTeamCost;
    const hubspotRevenueIncGst = hubspotMrrInc[month] ?? 0;
    const xeroRevenueIncGst = xeroRevenue * gstDivisor;
    const activeRevenueIncGst = hubspotRevenueIncGst;
    return { month, revenue: rev, cost, margin: rev - cost, hubspotRevenue, xeroRevenue, hubspotRevenueIncGst, xeroRevenueIncGst, activeRevenue, activeRevenueIncGst };
  });

  // Quarterly trend: aggregate monthly into quarters
  const quarterMap = new Map<string, { hubspotRevenue: number; xeroRevenue: number; hubspotRevenueIncGst: number; xeroRevenueIncGst: number; revenue: number; cost: number }>();
  for (const m of monthlyTrend) {
    const [y, mo] = m.month.split("-").map(Number);
    const q = Math.ceil(mo / 3);
    const qKey = `Q${q} ${y}`;
    const existing = quarterMap.get(qKey) || { hubspotRevenue: 0, xeroRevenue: 0, hubspotRevenueIncGst: 0, xeroRevenueIncGst: 0, revenue: 0, cost: 0 };
    existing.hubspotRevenue += m.hubspotRevenue;
    existing.xeroRevenue += m.xeroRevenue;
    existing.hubspotRevenueIncGst += m.hubspotRevenueIncGst;
    existing.xeroRevenueIncGst += m.xeroRevenueIncGst;
    existing.revenue += m.revenue;
    existing.cost += m.cost;
    quarterMap.set(qKey, existing);
  }
  const quarterlyTrend = Array.from(quarterMap.entries())
    .map(([quarter, d]) => ({
      quarter,
      hubspotRevenue: Math.round(d.hubspotRevenue),
      xeroRevenue: Math.round(d.xeroRevenue),
      hubspotRevenueIncGst: Math.round(d.hubspotRevenueIncGst),
      xeroRevenueIncGst: Math.round(d.xeroRevenueIncGst),
      revenue: Math.round(d.revenue),
      cost: Math.round(d.cost),
      margin: Math.round(d.revenue - d.cost),
    }))
    .sort((a, b) => {
      const [aQ, aY] = a.quarter.split(" ");
      const [bQ, bY] = b.quarter.split(" ");
      const yd = parseInt(aY, 10) - parseInt(bY, 10);
      if (yd !== 0) return yd;
      return parseInt(aQ.slice(1), 10) - parseInt(bQ.slice(1), 10);
    });

  // By client (revenue ex-GST)
  const clientRevMap = new Map<
    string,
    { clientId: string; clientName: string; revenue: number; cost: number }
  >();

  for (const f of financials) {
    const existing = clientRevMap.get(f.clientId) || {
      clientId: f.clientId,
      clientName: f.client.name,
      revenue: 0,
      cost: 0,
    };
    if ((f.type === "retainer" || f.type === "project") && f.source === "hubspot") {
      existing.revenue += f.amount;
    } else if (f.type === "cost") {
      existing.cost += f.amount;
    }
    clientRevMap.set(f.clientId, existing);
  }

  const byClient = Array.from(clientRevMap.values())
    .filter((c) => c.revenue > 0) // exclude clients with no HubSpot revenue (e.g. synthetic Xero P&L client)
    .map((c) => ({
      ...c,
      margin: c.revenue - c.cost,
      marginPercent: c.revenue > 0 ? ((c.revenue - c.cost) / c.revenue) * 100 : 0,
    }))
    .sort((a, b) => b.revenue - a.revenue);

  // Division revenue trend — deal-based MRR per service line (active windows),
  // ex-GST, by the deal's contentPackageType. "social and ads management"
  // splits 50/50 between SMM and Ads.
  const divisionRevenueTrend = monthRange.map((month) => {
    const divRev: Record<string, number> = {
      "Content Delivery": 0,
      "Social Media Management": 0,
      "Ads Management": 0,
    };
    const divDeals: Record<string, { name: string; amount: number }[]> = {
      "Content Delivery": [],
      "Social Media Management": [],
      "Ads Management": [],
    };
    const add = (div: string, amt: number, name: string) => {
      divRev[div] += amt;
      divDeals[div].push({ name, amount: Math.round(amt) });
    };
    for (const d of hubspotDeals) {
      if (d.clientId && excludedIds.has(d.clientId)) continue;
      if (downsells.heldOutIds.has(d.id)) continue;
      const { startKey, churnKey } = windowKeys(d, downsells);
      if (!startKey) continue;
      if (!(month >= startKey && (!churnKey || month < churnKey))) continue;
      const amt = d.amountExGst ?? 0;
      if (!amt) continue;
      const split = dealDivisionSplit(d.contentPackageType);
      const label = split.length > 1 ? `${d.name} (Full Suite)` : d.name;
      for (const { division, fraction } of split) add(division, amt * fraction, label);
    }
    for (const k of Object.keys(divDeals)) divDeals[k].sort((a, b) => b.amount - a.amount);
    return {
      month: formatMonth(month),
      rawMonth: month,
      "Content Delivery": Math.round(divRev["Content Delivery"]),
      "Social Media Management": Math.round(divRev["Social Media Management"]),
      "Ads Management": Math.round(divRev["Ads Management"]),
      deals: divDeals,
    };
  });

  // At-risk clients
  const atRiskClients = byClient
    .filter((c) => c.marginPercent < marginWarning && c.revenue > 0)
    .map((c) => ({
      clientId: c.clientId,
      clientName: c.clientName,
      marginPercent: c.marginPercent,
      reason:
        c.marginPercent < 0
          ? "Negative margin"
          : `Margin below ${marginWarning}%`,
    }));

  return {
    totalRevenue,
    totalCost,
    totalMargin,
    avgMarginPercent,
    annualizedRevenue,
    annualizedProfit,
    revenueBySource,
    monthlyTrend,
    quarterlyTrend,
    byClient,
    atRiskClients,
    divisionRevenueTrend,
  };
}

/**
 * Cumulative Xero revenue for the current calendar year so far — the sum of
 * monthly Xero P&L Total Income (ex-GST) from January through the current
 * month. Independent of the dashboard date-range picker: always "this year to
 * date". Reads the same FinancialRecord rows (source=xero, retainer/project)
 * that feed the Xero revenue charts.
 */
export async function getYtdXeroRevenue(): Promise<{
  exGst: number;
  fromMonth: string;
  throughMonth: string;
  monthsWithData: number;
}> {
  const now = new Date();
  const year = now.getFullYear();
  const fromMonth = `${year}-01`;
  const throughMonth = `${year}-${String(now.getMonth() + 1).padStart(2, "0")}`;

  const records = await db.financialRecord.findMany({
    where: {
      source: "xero",
      type: { in: ["retainer", "project"] },
      month: { gte: fromMonth, lte: throughMonth },
    },
    select: { amount: true, month: true },
  });

  const exGst = records.reduce((s, r) => s + r.amount, 0);
  const monthsWithData = new Set(records.map((r) => r.month)).size;
  return { exGst: Math.round(exGst), fromMonth, throughMonth, monthsWithData };
}

// ---------------------------------------------------------------------------
// New Revenue vs Churn by Month
// ---------------------------------------------------------------------------

export interface RevenueVsChurnClient {
  id: string;
  name: string;
  retainerValue: number;
  /**
   * Unique per-entry key for list rendering. A downsell contraction shares its
   * client id with any other deal that client churned in the same month, so the
   * id alone is not unique; the link still needs the client id, hence both.
   */
  entryKey?: string;
}

export interface UndatedChurn {
  id: string;
  name: string;
  revenue: number;
  stageLabel: string | null;
}

export interface RevenueVsChurnRow {
  month: string;
  newRevenue: number;
  churnedRevenue: number;
  net: number;
  newClients: RevenueVsChurnClient[];
  churnedClients: RevenueVsChurnClient[];
  /**
   * The same month counting recurring work only — one-off projects and ad-hoc
   * jobs removed from both sides.
   *
   * A one-off starting is not new recurring revenue and a one-off ending is not
   * churn: the job simply finished as sold. Leaving them in makes a busy month
   * of project work look like a wave of wins followed by a wave of losses, and
   * it is why a shoot or a website build shows up in the churned list.
   */
  recurring: {
    newRevenue: number;
    churnedRevenue: number;
    net: number;
    newClients: RevenueVsChurnClient[];
    churnedClients: RevenueVsChurnClient[];
  };
}


/**
 * New vs churned revenue per month, derived from HubSpot deal dates directly:
 *  - A deal counts as NEW revenue in the month of its startDate (fallback closeDate).
 *  - A deal counts as CHURNED revenue in the month of its churnDate.
 * Amount is the deal's ex-GST value.
 *
 * This replaces the previous approach of inferring churn from the presence of
 * monthly FinancialRecord rows, which produced phantom churn when the current
 * month was only partially synced and broke when category formats drifted
 * (deal:* vs hubspot:*). Reading deal dates is exact and immune to both.
 */
export async function getRevenueVsChurn(months = 12): Promise<RevenueVsChurnRow[]> {
  const monthRange = getMonthRange(months);

  const [excludedIds, deals, downsells] = await Promise.all([
    getExcludedClientIds(),
    db.hubspotDeal.findMany({
      where: { OR: [{ stage: "closed_won" }, { churnDate: { not: null } }] },
      select: DOWNSELL_DEAL_SELECT,
    }),
    getDownsellResolution(),
  ]);

  const monthKeyOf = (d: Date | null | undefined): string | null => {
    if (!d) return null;
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  };

  // Project work: sold as a job, not a retainer. Same test the divisional
  // surfaces use, so "recurring" means the same thing across the tool.
  const isProjectWork = (d: (typeof deals)[number]) =>
    isOneOff(d) || /ad[\s-]?hoc/i.test(d.name);

  return monthRange.map((month) => {
    let newRevenue = 0;
    let churnedRevenue = 0;
    const newClients: RevenueVsChurnClient[] = [];
    const churnedClients: RevenueVsChurnClient[] = [];
    let recNewRevenue = 0;
    let recChurnedRevenue = 0;
    const recNewClients: RevenueVsChurnClient[] = [];
    const recChurnedClients: RevenueVsChurnClient[] = [];

    for (const d of deals) {
      if (d.clientId && excludedIds.has(d.clientId)) continue;
      // Unpaired downsells are held out until their HubSpot data is complete.
      if (downsells.heldOutIds.has(d.id)) continue;
      const amt = d.amountExGst ?? d.amount ?? 0;
      if (!amt) continue;

      // A downsell replacement is never new business, and the deal it replaces
      // never churns in full — the pair contributes its net contraction below.
      // entryKey is the DEAL id; id stays the client id so the drill-down link
      // still resolves to the client page. Without a per-deal key, every deal a
      // client moved in one month rendered under the same React key — three
      // Blue Light Card deals starting in October shared one — and React reused
      // the DOM nodes instead of replacing them, so rows from the New panel
      // survived into the Churned panel. The totals stayed right because they
      // are summed from the data, which is what made it look like a data bug.
      const entry = { id: d.clientId ?? d.id, entryKey: d.id, name: d.name, retainerValue: Math.round(amt) };
      const recurringDeal = !isProjectWork(d);
      if (monthKeyOf(d.startDate ?? d.closeDate) === month && !downsells.successorIds.has(d.id)) {
        newRevenue += amt;
        newClients.push(entry);
        if (recurringDeal) {
          recNewRevenue += amt;
          recNewClients.push(entry);
        }
      }
      if (monthKeyOf(d.churnDate) === month && !downsells.predecessorIds.has(d.id)) {
        churnedRevenue += amt;
        churnedClients.push(entry);
        if (recurringDeal) {
          recChurnedRevenue += amt;
          recChurnedClients.push(entry);
        }
      }
    }

    // Net movement for each downsell pair handing over this month. A positive
    // contraction is churn; a larger replacement books the increase as new
    // revenue, so no chart ever renders a negative bar.
    for (const p of downsells.contractionsByMonth.get(month) ?? []) {
      if (p.clientId && excludedIds.has(p.clientId)) continue;
      // A downsell is a retainer moving to a smaller retainer, so the
      // contraction belongs in both views.
      if (p.contractionExGst > 0) {
        const entry = {
          // Client id keeps the drill-down link resolving to the actual
          // client; entryKey (the successor's deal id) keeps the list key
          // unique when a client has BOTH a downsell and a separately-churned
          // deal in the same month, which would otherwise share the same id.
          id: p.clientId ?? p.successorId,
          entryKey: p.successorId,
          name: `${p.predecessorName} (downsell)`,
          retainerValue: p.contractionExGst,
        };
        churnedRevenue += p.contractionExGst;
        churnedClients.push(entry);
        recChurnedRevenue += p.contractionExGst;
        recChurnedClients.push(entry);
      } else if (p.contractionExGst < 0) {
        const gain = -p.contractionExGst;
        const entry = {
          id: p.clientId ?? p.successorId,
          entryKey: p.successorId,
          name: `${p.predecessorName} (upgrade)`,
          retainerValue: gain,
        };
        newRevenue += gain;
        newClients.push(entry);
        recNewRevenue += gain;
        recNewClients.push(entry);
      }
    }

    return {
      month,
      newRevenue: Math.round(newRevenue),
      churnedRevenue: Math.round(churnedRevenue),
      net: Math.round(newRevenue - churnedRevenue),
      newClients,
      churnedClients,
      recurring: {
        newRevenue: Math.round(recNewRevenue),
        churnedRevenue: Math.round(recChurnedRevenue),
        net: Math.round(recNewRevenue - recChurnedRevenue),
        newClients: recNewClients,
        churnedClients: recChurnedClients,
      },
    };
  });
}

/**
 * Deals that have stopped paying but carry no churn date.
 *
 * The churn bars are keyed on churn_date, so a deal without one sits in no
 * month at all: its revenue leaves the book silently and no churn is ever
 * recorded against it. Three live deals worth $26,500 were in this state when
 * it was found, which is why a November that felt like $60k of churn reported
 * $29,500.
 *
 * Zero-value deals are excluded — the legacy Urban Swan book has a long tail of
 * them, and they change no figure whether dated or not.
 */
export async function getUndatedChurn(): Promise<UndatedChurn[]> {
  const excludedIds = await getExcludedClientIds();
  const rows = await db.hubspotDeal.findMany({
    where: {
      churnDate: null,
      stage: "churned",
      amountExGst: { gt: 0 },
    },
    select: { id: true, clientId: true, name: true, amountExGst: true, stageLabel: true },
    orderBy: { amountExGst: "desc" },
  });
  return rows
    .filter((d) => !(d.clientId && excludedIds.has(d.clientId)))
    .map((d) => ({
      id: d.id,
      name: d.name.trim(),
      revenue: Math.round(d.amountExGst ?? 0),
      stageLabel: d.stageLabel,
    }));
}
