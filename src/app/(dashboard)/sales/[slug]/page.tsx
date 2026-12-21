import { redirect, notFound } from "next/navigation";
import { getSession, isDivisionLead, isSalesLead, hasRole } from "@/lib/auth";
import { salespersonBySlug, salespersonByEmail } from "@/lib/analytics/salespeople";
import { getMichaelSalesData } from "@/lib/analytics/michael-sales";
import { getSalesActivity } from "@/lib/analytics/sales-activity";
import { getCallActivity } from "@/lib/analytics/call-activity";
import { getMeetingsBooked } from "@/lib/analytics/meetings-booked";
import { isGrain, type Grain } from "@/lib/analytics/period-buckets";
import { GrainToggle } from "@/components/dashboard/grain-toggle";
import { getCommissionSales } from "@/lib/analytics/commission-sales";
import { CommissionSalesView } from "@/components/dashboard/commission-sales-view";
import { SalesPersonBoard } from "@/components/dashboard/sales-person-board";

export const dynamic = "force-dynamic";

/**
 * One salesperson's board.
 *
 * A sales_lead only ever sees their OWN, whatever slug they type — the same
 * fail-closed rule the divisional dashboards use. Leadership may open anyone's.
 */
export default async function SalesPersonPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ by?: string }>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");
  if (isDivisionLead(session)) redirect("/division");

  const { slug } = await params;
  const requested = salespersonBySlug(slug);
  if (!requested) notFound();

  const own = salespersonByEmail(session.email);
  if (isSalesLead(session)) {
    if (!own) redirect("/");
    if (own.slug !== requested.slug) redirect(`/sales/${own.slug}`);
  } else if (!hasRole(session, "viewer")) {
    redirect("/");
  }

  const person = requested;
  const { by } = await searchParams;
  const grain: Grain = isGrain(by) ? by : "week";
  const path = `/sales/${person.slug}`;

  if (person.goalModel === "commission") {
    const [commission, activity, calls, meetings, sales] = await Promise.all([
      getCommissionSales(person),
      getSalesActivity(52, person.ownerId),
      getCallActivity(90, person.ownerId),
      getMeetingsBooked(365, person.ownerId),
      getMichaelSalesData(person.ownerId, person.name),
    ]);
    return (
      <CommissionSalesView
        createdDeals={sales.createdDeals}
        grain={grain}
        grainToggle={<GrainToggle grain={grain} path={path} />}
        data={commission}
        activity={activity}
        callActivity={calls}
        meetings={meetings}
      />
    );
  }

  const [data, activity, callActivity, meetings] = await Promise.all([
    getMichaelSalesData(person.ownerId, person.name),
    getSalesActivity(52, person.ownerId),
    getCallActivity(90, person.ownerId),
    getMeetingsBooked(365, person.ownerId),
  ]);
  return (
    <SalesPersonBoard
      data={data}
      activity={activity}
      callActivity={callActivity}
      meetings={meetings}
      grain={grain}
      path={path}
    />
  );
}
