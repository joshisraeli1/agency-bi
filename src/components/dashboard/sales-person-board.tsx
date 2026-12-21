import { formatMonth } from "@/lib/utils";
import { MichaelCharts } from "@/components/dashboard/michael-charts";
import { MichaelGoals } from "@/components/dashboard/michael-goals";
import { MichaelTiles } from "@/components/dashboard/michael-tiles";
import { MichaelPipelineChart } from "@/components/dashboard/michael-pipeline-chart";
import { MichaelCommissionSection } from "@/components/dashboard/michael-commission";
import { SalesActivityCharts } from "@/components/dashboard/sales-activity-charts";
import { CallActivityChart } from "@/components/dashboard/call-activity-chart";
import { MeetingsBookedChart } from "@/components/dashboard/meetings-booked-chart";
import { DealsCreatedChart } from "@/components/dashboard/deals-created-chart";
import { GrainToggle } from "@/components/dashboard/grain-toggle";
import type { Grain } from "@/lib/analytics/period-buckets";
import type { MichaelSalesData } from "@/lib/analytics/michael-sales";
import type { SalesActivity } from "@/lib/analytics/sales-activity";
import type { CallActivity } from "@/lib/analytics/call-activity";
import type { MeetingsBooked } from "@/lib/analytics/meetings-booked";

/**
 * A revenue-targeted salesperson's board.
 *
 * Lifted out of the old /michael page unchanged so it can serve any owner —
 * the data function takes the owner now, and this renders whatever it is given.
 */
export function SalesPersonBoard({
  data,
  activity,
  callActivity,
  meetings,
  grain,
  path,
}: {
  data: MichaelSalesData;
  activity: SalesActivity;
  callActivity: CallActivity;
  meetings: MeetingsBooked;
  grain: Grain;
  /** This board's URL, for the Daily / Weekly / Monthly links. */
  path: string;
}) {
  const revenueChartData = data.monthlyRevenue.map((m) => ({
    month: formatMonth(m.month),
    revenue: Math.round(m.value),
    deals: (data.mrrDealsByMonth[m.month] ?? []).map((d) => ({ name: d.name, amount: Math.round(d.amount) })),
  }));

  const newRevenueChartData = data.newRevenuePerMonth.map((m) => ({
    month: formatMonth(m.month),
    newRevenue: Math.round(m.value),
    deals: (data.newRevenueDealsByMonth[m.month] ?? []).map((d) => ({ name: d.name, amount: Math.round(d.amount) })),
  }));

  const dealsCreatedChartData = data.dealsCreatedPerMonth.map((m) => ({
    month: formatMonth(m.month),
    deals: m.value,
    dealList: (data.createdDealsByMonth[m.month] ?? []).map((d) => ({ name: d.name, amount: Math.round(d.amount) })),
  }));

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-3xl font-bold">{data.ownerName}</h1>
          <p className="text-muted-foreground mt-1">Sales activity · last 24 months</p>
        </div>
        <GrainToggle grain={grain} path={path} />
      </div>

      <MichaelTiles
        currentMrr={data.currentMrr}
        currentMrrDeals={data.currentMrrDeals}
        lifetimeRevenue={data.lifetimeRevenue}
        lifetimeDeals={data.lifetimeDeals}
        activeDealCount={data.activeDealCount}
        activeDeals={data.activeDeals}
        dealsCreatedLast12mo={data.dealsCreatedLast12mo}
        dealsCreated12moDeals={data.dealsCreated12moDeals}
      />

      {/* The north star: deals created, net new vs re-engage, at the chosen grain. */}
      <DealsCreatedChart deals={data.createdDeals} grain={grain} />

      <MichaelGoals goals={data.goals} progress={data.progress} />

      <MichaelCharts
        revenueData={revenueChartData}
        newRevenueData={newRevenueChartData}
        dealsCreatedData={dealsCreatedChartData}
        mrrGoal={data.goals.recurringRevenue}
        dealsGoal={data.goals.dealsCreated.monthly}
        newRevGoal={data.goals.newRevenue.monthly}
        slotBeforeNewRevenue={<MichaelPipelineChart data={data.pipeline} />}
      />

      {/* Outreach activity — weekly emails sent and calls logged */}
      <SalesActivityCharts weeks={activity.weeks} />

      {/* Daily dialler output and call outcomes */}
      <CallActivityChart data={callActivity} />

      {/* Secondary to deals created, so it sits below the activity charts. */}
      <MeetingsBookedChart meetings={meetings.days.flatMap((d) => d.meetings)} upcoming={meetings.upcoming} grain={grain} />

      <MichaelCommissionSection data={data.commission} />
    </div>
  );
}
