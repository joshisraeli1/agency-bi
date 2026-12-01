import { Suspense } from "react";
import { db } from "@/lib/db";
import { getAgencyKPIs } from "@/lib/analytics/agency-kpis";
import { getActiveRevenueSnapshot, getDivisionGoals, getAvgClientTenureMonths, getRevenueComposition } from "@/lib/analytics/active-revenue";
import { getAvgDealSizeComparison } from "@/lib/analytics/avg-deal-size-comparison";
import { getOneOffSales } from "@/lib/analytics/one-off-sales";
import { getDivisionSummaryByMonth } from "@/lib/analytics/division-summary";
import { getBusinessBalance } from "@/lib/analytics/business-balance";
import { getUpsellTrend } from "@/lib/analytics/upsell-trend";
import { getDealSourceBreakdown } from "@/lib/analytics/deal-source";
import { getCumulativeDivisionRevenueFY } from "@/lib/analytics/division-fy";
import { DivisionGoals } from "@/components/dashboard/division-goals";
import { CumulativeDivisionRevenueChart } from "@/components/dashboard/cumulative-division-revenue-chart";
import { RevenueCompositionChart } from "@/components/dashboard/revenue-composition-chart";
import { AvgDealSizeComparisonCard } from "@/components/dashboard/avg-deal-size-comparison";
import { OneOffSalesChart } from "@/components/dashboard/one-off-sales-chart";
import {
  getLTVData,
  getRevenueByServiceType,
  getClientHealthData,
  getSourceDiscrepancy,
  getIndustryBreakdown,
  getNewClientDealSize,
} from "@/lib/analytics/advanced-analytics";
import {
  getMonthlyChurn,
} from "@/lib/analytics/margin-analytics";
import { getChurnReasons } from "@/lib/analytics/churn-reasons";
import { getContractDuration } from "@/lib/analytics/contract-duration";
import { ContractDurationChart } from "@/components/dashboard/contract-duration-chart";
import { formatCurrency, formatPercent, resolveMonthsParam } from "@/lib/utils";
import { StatCard } from "@/components/charts/stat-card";
import { AdvancedCharts } from "@/components/dashboard/advanced-charts";
import { BusinessBalanceChart } from "@/components/dashboard/business-balance-chart";
import { UpsellTrendCharts } from "@/components/dashboard/upsell-trend-charts";
import { DealSourceSection } from "@/components/dashboard/deal-source-section";
import { ProfitabilitySection } from "@/components/dashboard/profitability-section";
import { ChurnRateSection } from "@/components/dashboard/churn-rate-section";
import { ChurnReasonsSection } from "@/components/dashboard/churn-reasons-section";
import { DealSizeChart } from "@/components/dashboard/deal-size-chart";
import { DiscrepancyTable } from "@/components/dashboard/discrepancy-table";
import { DateRangePicker } from "@/components/dashboard/date-range-picker";
import { DollarSign, Building, UserCheck, Receipt, Clock } from "lucide-react";

interface Props {
  searchParams: Promise<{ months?: string }>;
}

export default async function AnalyticsPage({ searchParams }: Props) {
  const { months: monthsParam } = await searchParams;
  const months = resolveMonthsParam(monthsParam);
  const [
    data,
    ltv,
    revenueByType,
    clientHealth,
    discrepancy,
    industryBreakdown,
    newClientDealSize,
    monthlyChurn,
    churnReasons,
    avgDealSizeResult,
    clientCount,
    activeSnapshot,
    divisionGoals,
    avgDealSizeComparison,
    oneOffSales,
    avgTenure,
    cumulativeDivisionFY,
    revenueComposition,
    divisionSummary,
    businessBalance,
    upsellTrend,
    dealSource,
    contractDuration,
  ] = await Promise.all([
    getAgencyKPIs(months),
    getLTVData(),
    getRevenueByServiceType(months),
    getClientHealthData(),
    getSourceDiscrepancy(months),
    getIndustryBreakdown(),
    getNewClientDealSize(months),
    getMonthlyChurn(12),
    getChurnReasons(months),
    db.client.aggregate({
      where: { status: "active", OR: [{ hubspotDealId: { not: null } }, { hubspotCompanyId: { not: null } }], retainerValue: { gt: 0 } },
      _avg: { retainerValue: true },
    }),
    db.client.count({ where: { status: "active", OR: [{ hubspotDealId: { not: null } }, { hubspotCompanyId: { not: null } }] } }),
    getActiveRevenueSnapshot(),
    getDivisionGoals(),
    getAvgDealSizeComparison(),
    getOneOffSales(months),
    getAvgClientTenureMonths(),
    getCumulativeDivisionRevenueFY(),
    getRevenueComposition(),
    getDivisionSummaryByMonth(12),
    getBusinessBalance(),
    getUpsellTrend(12),
    getDealSourceBreakdown(),
    getContractDuration(18),
  ]);

  // retainerValue is ex-GST (stored from HubSpot's amount__excl_gst_); display directly
  const avgDealSize = Math.round(avgDealSizeResult._avg.retainerValue ?? 0);

  // Monthly revenue — deal-based inc/ex-GST straight from the snapshot, matching
  // the Overview page exactly. inc-GST is the sum of each deal's Amount, NOT a
  // flat ex×1.1 (which overstated it, since deals aren't all exactly 10% GST).
  const monthlyRevenueExGst = activeSnapshot.monthlyRevenueExGst;
  const monthlyRevenueIncGst = activeSnapshot.monthlyRevenueIncGst;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold">Analytics</h1>
          <p className="text-muted-foreground mt-1">Agency-wide KPIs and performance metrics</p>
        </div>
        <Suspense>
          <DateRangePicker />
        </Suspense>
      </div>

      {/* 1. Stat Cards — sourced from revenueOverview to match Overview page */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-7 gap-4">
        <StatCard
          title="Monthly Revenue (inc GST)"
          value={formatCurrency(monthlyRevenueIncGst)}
          icon={<Receipt className="h-4 w-4 text-muted-foreground" />}
        />
        <StatCard
          title="Monthly Revenue (ex GST)"
          value={formatCurrency(monthlyRevenueExGst)}
          icon={<Receipt className="h-4 w-4 text-muted-foreground" />}
        />
        <StatCard
          title="Avg Deal Size"
          value={formatCurrency(avgDealSize)}
          description="Active clients"
          icon={<Receipt className="h-4 w-4 text-muted-foreground" />}
        />
        <StatCard
          title="Annualised Revenue"
          value={formatCurrency(monthlyRevenueExGst * 12)}
          icon={<DollarSign className="h-4 w-4 text-muted-foreground" />}
        />
        <StatCard
          title="Active Clients"
          value={String(clientCount)}
          icon={<Building className="h-4 w-4 text-muted-foreground" />}
        />
        <StatCard
          title="Client Retention"
          value={formatPercent(data.clientRetention)}
          description={`${data.totalTeamMembers} team members`}
          icon={<UserCheck className="h-4 w-4 text-muted-foreground" />}
        />
        <StatCard
          title="Avg Tenure"
          value={`${avgTenure.months} mo`}
          description={`${avgTenure.clientCount} active clients`}
          icon={<Clock className="h-4 w-4 text-muted-foreground" />}
        />
      </div>

      {/* 2. Profitability Section — HubSpot + Xero division tables & Xero margin trend */}
      <ProfitabilitySection divisionSummary={divisionSummary} />

      {/* How each revenue dollar was allocated, by financial year */}
      <BusinessBalanceChart data={businessBalance} />

      {/* Expansion revenue: upsell dollars and upsells as a share of the book */}
      <UpsellTrendCharts data={upsellTrend} />

      {/* Project work, which every recurring surface deliberately excludes */}
      <OneOffSalesChart data={oneOffSales} />

      {/* Where the live book came from */}
      <DealSourceSection data={dealSource} />

      {/* How long clients stay, against the year's 9-month goal */}
      <ContractDurationChart data={contractDuration} />

      {/* 3. Monthly Churn Rate */}
      <ChurnRateSection data={monthlyChurn} />

      {/* 3b. Reasons for Churn — HubSpot "Reasons for Churn" multi-select */}
      <ChurnReasonsSection data={churnReasons} />

      {/* Avg. Deal Size Improvements — Jun 2025 vs Jun 2026 by package type */}
      <AvgDealSizeComparisonCard data={avgDealSizeComparison} />

      {/* Average Deal Size Over Time */}
      <DealSizeChart data={newClientDealSize} />

      {/* 7. Advanced Charts */}
      <AdvancedCharts
        ltv={ltv}
        revenueByType={revenueByType}
        clientHealth={clientHealth}
        industryBreakdown={industryBreakdown}
        kpiData={data}
      />

      {/* Revenue Composition — moved to the bottom, month-selectable */}
      <RevenueCompositionChart byMonth={revenueComposition.byMonth} />

      {/* Divisional goal tracking. Kept at the foot of the page: it is a
          target-setting view rather than a reading of what happened, and it
          crowded the trend charts above when it sat at the top. */}
      <DivisionGoals byPackageType={activeSnapshot.byPackageType} goals={divisionGoals} />

      <CumulativeDivisionRevenueChart data={cumulativeDivisionFY} goals={divisionGoals} />

    </div>
  );
}
