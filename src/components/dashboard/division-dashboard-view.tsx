"use client";

import { useState } from "react";
import {
  BarChart,
  Bar,
  LabelList,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from "recharts";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { TrendingUp, Users, Receipt, ArrowLeftRight } from "lucide-react";
import { formatCurrency } from "@/lib/utils";
import type { DivisionDashboard, DivisionMonth } from "@/lib/analytics/division-dashboard";
import type { DivisionGoalProgress } from "@/lib/analytics/division-goals";
import { DivisionBonusCard } from "@/components/dashboard/division-bonus-card";

// Reuses the set already validated for this dashboard: contrast >= 3:1 and
// CVD-separable against the chart surface in both light and dark mode.
const REVENUE_COLOR = "#ea580c";
// Matches the overview's New Revenue vs Churn chart, so the two read as one
// system rather than two takes on the same measure.
const NEW_COLOR = "#22c55e";
const CHURN_COLOR = "#ef4444";
// Project work gets its own hue rather than joining the green bar. It is
// revenue won, but it is not recurring — folding it into "New Revenue" would
// oblige the chart to churn it again next month, which is exactly the
// distortion the agency-level chart has a toggle to avoid.
const PROJECT_COLOR = "#7c3aed";

const fmtAxis = (v: number) => (Math.abs(v) >= 1000 ? `$${Math.round(v / 1000)}K` : `$${v}`);

function Tile({ icon, label, value, note }: { icon: React.ReactNode; label: string; value: string; note?: string }) {
  return (
    <Card>
      <CardContent className="pt-6">
        <div className="flex items-center gap-2 text-muted-foreground text-sm">
          {icon}
          {label}
        </div>
        <p className="text-2xl font-semibold tabular-nums mt-2">{value}</p>
        {note && <p className="text-muted-foreground text-xs mt-1">{note}</p>}
      </CardContent>
    </Card>
  );
}

export function DivisionDashboardView({
  data,
  displayName,
  goals,
}: {
  data: DivisionDashboard;
  displayName: string;
  goals?: DivisionGoalProgress | null;
}) {
  const [selected, setSelected] = useState<{
    month: DivisionMonth;
    kind: "new" | "churn" | "project";
  } | null>(null);
  const [revenueMonth, setRevenueMonth] = useState<DivisionMonth | null>(null);

  // 18 months are fetched so the bonus period is fully covered; the charts stay
  // at 12 so they don't get unreadably dense.
  const months = data.months.slice(-12);
  const { clients } = data;
  const latest = months[months.length - 1];
  const prev = months[months.length - 2];
  const change = prev && prev.revenue > 0 ? ((latest.revenue - prev.revenue) / prev.revenue) * 100 : null;

  const step = months.length > 8 ? 2 : 1;
  const ticks = months.filter((_, i) => i % step === 0).map((m) => m.label);

  // Both series positive and drawn side by side, as on the overview. Churn as a
  // negative made the axis run below zero and the bars read as a diverging
  // measure, which is harder to compare at a glance than two bars of equal footing.
  const hasProjects = months.some((m) => m.projectRevenue > 0);
  const movementData = months.map((m) => ({
    label: m.label,
    "New Revenue": m.newRevenue,
    "Churned Revenue": m.churnedRevenue,
    "Project work": m.projectRevenue,
    month: m.month,
  }));

  // A zero month must still be labelled "$0". Hiding the label leaves a gap
  // where a bar should be, which reads as missing data rather than as nothing
  // having happened — and a month with no churn is a result worth seeing.
  const formatLabel = (value: unknown) => {
    const v = Number(value);
    if (v === 0) return "$0";
    if (v >= 1000) return `$${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}K`;
    return `$${Math.round(v)}`;
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold">{displayName}</h1>
        <p className="text-muted-foreground mt-1">
          Your division&apos;s revenue — retainers plus the project work you delivered. All figures
          exclude GST.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Tile
          icon={<Receipt className="h-4 w-4" />}
          label="Revenue this month"
          value={formatCurrency(data.currentRevenue)}
          note={
            data.currentProjectRevenue > 0
              ? `${formatCurrency(data.currentRecurringRevenue)} recurring + ${formatCurrency(data.currentProjectRevenue)} project work`
              : change === null
                ? undefined
                : `${change >= 0 ? "+" : ""}${change.toFixed(1)}% vs ${prev.label}`
          }
        />
        <Tile icon={<Users className="h-4 w-4" />} label="Clients" value={String(data.currentClientCount)} />
        {data.currentProjectRevenue > 0 && (
          <Tile
            icon={<Receipt className="h-4 w-4" />}
            label={`Project work — ${latest.label}`}
            value={formatCurrency(data.currentProjectRevenue)}
            note={`Included above · ${data.currentProjects.map((p) => p.name).join(", ")}`}
          />
        )}
        <Tile
          icon={<TrendingUp className="h-4 w-4" />}
          label="Average deal size"
          value={formatCurrency(data.avgDealSize)}
        />
        <Tile
          icon={<ArrowLeftRight className="h-4 w-4" />}
          label={`Net movement — ${latest.label}`}
          value={formatCurrency(latest.newRevenue - latest.churnedRevenue)}
          note={`+${formatCurrency(latest.newRevenue)} new · −${formatCurrency(latest.churnedRevenue)} churned`}
        />
      </div>

      {goals && <DivisionBonusCard data={goals} />}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Revenue Over Time</CardTitle>
          <p className="text-muted-foreground text-sm mt-1">
            Monthly revenue for {displayName}, ex-GST. Click a month to see every client in it.
          </p>
        </CardHeader>
        <CardContent>
          <ResponsiveContainer width="100%" height={280}>
            <LineChart
              data={months}
              margin={{ top: 8, right: 12, bottom: 4, left: 4 }}
              style={{ cursor: "pointer" }}
              onClick={(state) => {
                const label = (state as { activeLabel?: string })?.activeLabel;
                const m = months.find((x) => x.label === label);
                if (m) setRevenueMonth((prev) => (prev?.month === m.month ? null : m));
              }}
            >
              <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-muted" />
              <XAxis dataKey="label" ticks={ticks} tick={{ fontSize: 11 }} tickLine={false} interval={0} />
              <YAxis tick={{ fontSize: 11 }} tickLine={false} axisLine={false} tickFormatter={fmtAxis} width={52} />
              <Tooltip
                formatter={(value, _n, item) => [
                  `${formatCurrency(Number(value ?? 0))} · ${item?.payload?.clientCount ?? 0} clients`,
                  "Revenue",
                ]}
                contentStyle={{ fontSize: 12, borderRadius: 8, border: "1px solid #e5e7eb" }}
              />
              <Line type="monotone" dataKey="revenue" stroke={REVENUE_COLOR} strokeWidth={2} dot={{ r: 3 }} activeDot={{ r: 5 }} />
            </LineChart>
          </ResponsiveContainer>

          {revenueMonth && (
            <div className="rounded-lg border p-4 mt-4">
              <div className="flex items-center justify-between gap-4">
                <p className="font-medium text-sm">
                  {revenueMonth.label}
                  <span className="text-muted-foreground font-normal">
                    {" "}· {formatCurrency(revenueMonth.revenue)} · {revenueMonth.clientCount} client
                    {revenueMonth.clientCount === 1 ? "" : "s"}
                  </span>
                </p>
                <button onClick={() => setRevenueMonth(null)} className="text-sm text-muted-foreground hover:underline shrink-0">
                  Close
                </button>
              </div>
              <ul className="mt-3 space-y-1 text-sm max-h-80 overflow-y-auto">
                {revenueMonth.liveClients.map((c) => (
                  <li key={c.id} className="flex justify-between gap-4 border-b last:border-0 py-0.5">
                    <span className="truncate">{c.name}</span>
                    <span className="tabular-nums shrink-0">{formatCurrency(c.revenue)}</span>
                  </li>
                ))}
                {revenueMonth.liveClients.length === 0 && (
                  <li className="text-muted-foreground">No recurring clients this month.</li>
                )}
              </ul>
              {revenueMonth.projects.length > 0 && (
                <>
                  <p className="text-xs font-medium text-muted-foreground mt-4 mb-1">
                    Project work · {formatCurrency(revenueMonth.projectRevenue)}
                  </p>
                  <ul className="space-y-1 text-sm">
                    {revenueMonth.projects.map((p, i) => (
                      <li key={`${p.id}-${i}`} className="flex justify-between gap-4 border-b last:border-0 py-0.5">
                        <span className="truncate">{p.name}</span>
                        <span className="tabular-nums shrink-0">{formatCurrency(p.revenue)}</span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <div className="flex justify-between gap-4 text-sm font-medium border-t mt-3 pt-2">
                <span>Total</span>
                <span className="tabular-nums">{formatCurrency(revenueMonth.revenue)}</span>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">New vs Churned Revenue</CardTitle>
          <p className="text-muted-foreground text-sm mt-1">
            Recurring revenue won and lost each month, with project work alongside — a campaign is
            revenue won, but it never recurs and so never churns. Click a bar to see which clients.
          </p>
        </CardHeader>
        <CardContent className="space-y-4">
          <ResponsiveContainer width="100%" height={280}>
            <BarChart
              data={movementData}
              margin={{ top: 20, right: 12, bottom: 4, left: 4 }}
              barGap={2}
              barCategoryGap="22%"
            >
              <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-muted" />
              <XAxis dataKey="label" ticks={ticks} tick={{ fontSize: 11 }} tickLine={false} interval={0} />
              <YAxis tick={{ fontSize: 11 }} tickLine={false} axisLine={false} tickFormatter={fmtAxis} width={52} />
              <Tooltip
                cursor={{ fill: "currentColor", fillOpacity: 0.06 }}
                formatter={(value, name) => [formatCurrency(Number(value ?? 0)), String(name)]}
                contentStyle={{ fontSize: 12, borderRadius: 8, border: "1px solid #e5e7eb" }}
              />
              <Legend />
              <Bar
                dataKey="New Revenue"
                fill={NEW_COLOR}
                radius={[4, 4, 0, 0]}
                maxBarSize={34}
                minPointSize={2}
                cursor="pointer"
                onClick={(bar) => {
                  const month = (bar as unknown as { payload?: { month?: string } })?.payload?.month;
                  const m = months.find((x) => x.month === month);
                  if (m) setSelected({ month: m, kind: "new" });
                }}
              >
                <LabelList
                  dataKey="New Revenue"
                  position="top"
                  formatter={formatLabel}
                  style={{ fontSize: 10, fill: NEW_COLOR, fontWeight: 600 }}
                />
              </Bar>
              <Bar
                dataKey="Churned Revenue"
                fill={CHURN_COLOR}
                radius={[4, 4, 0, 0]}
                maxBarSize={34}
                minPointSize={2}
                cursor="pointer"
                onClick={(bar) => {
                  const month = (bar as unknown as { payload?: { month?: string } })?.payload?.month;
                  const m = months.find((x) => x.month === month);
                  if (m) setSelected({ month: m, kind: "churn" });
                }}
              >
                <LabelList
                  dataKey="Churned Revenue"
                  position="top"
                  formatter={formatLabel}
                  style={{ fontSize: 10, fill: CHURN_COLOR, fontWeight: 600 }}
                />
              </Bar>
              {hasProjects && (
                <Bar
                  dataKey="Project work"
                  fill={PROJECT_COLOR}
                  radius={[4, 4, 0, 0]}
                  maxBarSize={34}
                  minPointSize={2}
                  cursor="pointer"
                  onClick={(bar) => {
                    const month = (bar as unknown as { payload?: { month?: string } })?.payload?.month;
                    const m = months.find((x) => x.month === month);
                    if (m) setSelected({ month: m, kind: "project" });
                  }}
                >
                  <LabelList
                    dataKey="Project work"
                    position="top"
                    formatter={formatLabel}
                    style={{ fontSize: 10, fill: PROJECT_COLOR, fontWeight: 600 }}
                  />
                </Bar>
              )}
          </BarChart>
          </ResponsiveContainer>

          {selected && (
            <div className="rounded-lg border p-4">
              <div className="flex items-center justify-between">
                <p className="font-medium text-sm">
                  {selected.kind === "new" ? "New" : selected.kind === "churn" ? "Churned" : "Project work"} —{" "}
                  {selected.month.label}
                </p>
                <button onClick={() => setSelected(null)} className="text-sm text-muted-foreground hover:underline">
                  Close
                </button>
              </div>
              <ul className="mt-3 space-y-1 text-sm">
                {(selected.kind === "new"
                  ? selected.month.newClients
                  : selected.kind === "churn"
                    ? selected.month.churnedClients
                    : selected.month.projects
                ).map((c, i) => (
                  <li key={`${c.id}-${i}`} className="flex justify-between">
                    <span>{c.name}</span>
                    <span className="tabular-nums">{formatCurrency(c.revenue)}</span>
                  </li>
                ))}
                {(selected.kind === "new"
                  ? selected.month.newClients
                  : selected.kind === "churn"
                    ? selected.month.churnedClients
                    : selected.month.projects
                ).length === 0 && <li className="text-muted-foreground">Nothing this month.</li>}
              </ul>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Clients</CardTitle>
          <p className="text-muted-foreground text-sm mt-1">
            {clients.length} live client{clients.length === 1 ? "" : "s"} in {displayName}, by monthly revenue ex-GST.
          </p>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-muted-foreground">
                  <th className="text-left font-medium py-2 px-3">Client</th>
                  <th className="text-right font-medium py-2 px-3">Revenue (MRR)</th>
                  <th className="text-right font-medium py-2 px-3">Share</th>
                </tr>
              </thead>
              <tbody>
                {clients.map((c) => (
                  <tr key={c.id} className="border-b">
                    <td className="py-2 px-3 font-medium">{c.name}</td>
                    <td className="text-right py-2 px-3 tabular-nums">{formatCurrency(c.revenue)}</td>
                    <td className="text-right py-2 px-3 tabular-nums">
                      {data.currentRevenue > 0 ? ((c.revenue / data.currentRevenue) * 100).toFixed(1) : "0.0"}%
                    </td>
                  </tr>
                ))}
                <tr className="font-semibold">
                  <td className="py-2 px-3">Total</td>
                  <td className="text-right py-2 px-3 tabular-nums">{formatCurrency(data.currentRevenue)}</td>
                  <td className="text-right py-2 px-3 tabular-nums">100%</td>
                </tr>
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
