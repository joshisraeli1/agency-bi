"use client";

import { useState } from "react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  ResponsiveContainer,
  LabelList,
} from "recharts";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CalendarClock } from "lucide-react";
import type { ContractDuration, ContractDurationPoint } from "@/lib/analytics/contract-duration";

const BAR = "#2563eb";
// The quarter still in progress: same hue, lighter step, so it reads as "so far".
const BAR_TO_DATE = "#93c5fd";

const mo = (v: number | null | undefined) => (v == null ? "—" : `${v} mo`);

interface Milestone extends ContractDurationPoint {
  quarter: string; // "Q2 FY27"
  toDate: boolean;
  change: number | null; // vs previous quarter
  valueLabel: string;
}

/** Australian financial-year quarter for a yyyy-MM month (FY runs Jul–Jun). */
function fyQuarter(month: string): string {
  const [y, m] = month.split("-").map(Number);
  const fy = m >= 7 ? y + 1 : y;
  const q = Math.floor(((m + 5) % 12) / 3) + 1;
  return `Q${q} FY${String(fy).slice(-2)}`;
}

/** Quarter-end points (Sep, Dec, Mar, Jun), plus the latest month if its quarter hasn't closed. */
function toMilestones(points: ContractDurationPoint[]): Milestone[] {
  const latest = points[points.length - 1];
  const picked = points.filter((p, i) => ["03", "06", "09", "12"].includes(p.month.slice(5)) || i === points.length - 1);
  const out: Milestone[] = [];
  for (const p of picked) {
    const prev = out[out.length - 1];
    out.push({
      ...p,
      quarter: fyQuarter(p.month),
      // The current month is still running even when it is a quarter end.
      toDate: p.month === latest.month,
      change: prev?.completedAvg != null && p.completedAvg != null ? Math.round((p.completedAvg - prev.completedAvg) * 10) / 10 : null,
      valueLabel: mo(p.completedAvg),
    });
  }
  return out;
}

function MilestoneTooltip({ active, payload, goal }: { active?: boolean; payload?: { payload: Milestone }[]; goal: number }) {
  const q = payload?.[0]?.payload;
  if (!active || !q) return null;
  return (
    <div className="rounded-md border bg-background px-3 py-2 text-xs shadow-sm space-y-1 min-w-[210px]">
      <p className="font-medium">
        {q.quarter} {q.toDate ? "(to date)" : ""}
      </p>
      <div className="flex justify-between gap-6">
        <span className="text-muted-foreground">Avg duration</span>
        <span className="tabular-nums font-medium">{mo(q.completedAvg)}</span>
      </div>
      {q.change != null && (
        <div className="flex justify-between gap-6">
          <span className="text-muted-foreground">vs previous quarter</span>
          <span className="tabular-nums">{q.change >= 0 ? "▲ +" : "▼ "}{q.change} mo</span>
        </div>
      )}
      <div className="flex justify-between gap-6">
        <span className="text-muted-foreground">vs {goal}-month goal</span>
        <span className="tabular-nums">
          {q.completedAvg == null ? "—" : q.completedAvg > goal ? `▲ ${Math.round((q.completedAvg - goal) * 10) / 10} mo ahead` : `▼ ${Math.round((goal - q.completedAvg) * 10) / 10} mo short`}
        </span>
      </div>
      <p className="text-muted-foreground border-t pt-1">
        {q.endedCount} clients ended in the 12 months to {q.label} · click for the list
      </p>
    </div>
  );
}

export function ContractDurationChart({ data }: { data: ContractDuration }) {
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null);
  const { points, goal } = data;
  if (points.length === 0) return null;

  const milestones = toMilestones(points);
  const latest = milestones[milestones.length - 1];
  const first = milestones[0];
  const selected = milestones.find((m) => m.month === selectedMonth) ?? null;
  const beating = latest.completedAvg != null && latest.completedAvg > goal;
  const gap = latest.completedAvg != null ? Math.round(Math.abs(latest.completedAvg - goal) * 10) / 10 : null;
  const max = Math.max(goal, ...milestones.map((m) => m.completedAvg ?? 0));

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <CalendarClock className="h-4 w-4" />
          Average Contract Duration
        </CardTitle>
        <p className="text-muted-foreground text-sm mt-1">
          Average months a client stayed, counting clients who left in the 12 months to each quarter
          end. Clients still with us aren&apos;t counted until they leave, so new signings don&apos;t
          drag it down. One-offs and projects are excluded.
        </p>
        <p className="text-sm mt-2">
          <span className="text-2xl font-semibold tabular-nums">{mo(latest.completedAvg)}</span>
          <span className="text-muted-foreground ml-2">
            {latest.quarter} to date · goal {goal} mo ·{" "}
            <span className={beating ? "text-green-700 dark:text-green-400 font-medium" : "text-red-700 dark:text-red-400 font-medium"}>
              {beating ? "▲ ahead by" : "▼ short by"} {gap ?? "—"} mo
            </span>
            {first.completedAvg != null && latest.completedAvg != null && first !== latest && (
              <> · up from {mo(first.completedAvg)} in {first.quarter}</>
            )}
          </span>
        </p>
      </CardHeader>
      <CardContent>
        <div
          className="h-[280px]"
          role="img"
          aria-label={`Average contract duration by quarter against a ${goal}-month goal: ${milestones.map((m) => `${m.quarter} ${mo(m.completedAvg)}`).join(", ")}`}
        >
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={milestones} margin={{ top: 24, right: 12, bottom: 4, left: 0 }} barCategoryGap="30%">
              <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-muted" />
              <XAxis dataKey="quarter" tick={{ fontSize: 12 }} tickLine={false} />
              <YAxis
                domain={[0, Math.ceil((max + 1) / 3) * 3]}
                tickFormatter={(v: number) => `${v} mo`}
                tick={{ fontSize: 11 }}
                tickLine={false}
                axisLine={false}
                width={48}
              />
              <Tooltip content={<MilestoneTooltip goal={goal} />} cursor={{ fill: "currentColor", fillOpacity: 0.05 }} />
              <Bar
                dataKey="completedAvg"
                radius={[4, 4, 0, 0]}
                maxBarSize={72}
                isAnimationActive={false}
                cursor="pointer"
                onClick={(bar) => {
                  const m = (bar as unknown as { payload?: Milestone })?.payload?.month;
                  if (m) setSelectedMonth((prev) => (prev === m ? null : m));
                }}
                shape={(props: unknown) => {
                  const { x, y, width, height, payload } = props as { x: number; y: number; width: number; height: number; payload: Milestone };
                  const r = Math.min(4, width / 2, height);
                  return (
                    <path
                      d={`M${x},${y + height} V${y + r} Q${x},${y} ${x + r},${y} H${x + width - r} Q${x + width},${y} ${x + width},${y + r} V${y + height} Z`}
                      fill={payload.toDate ? BAR_TO_DATE : BAR}
                    />
                  );
                }}
              >
                <LabelList dataKey="valueLabel" position="top" fontSize={12} fontWeight={600} fill="currentColor" />
              </Bar>
              {/* Drawn after the bars so the goal sits on top of them. */}
              <ReferenceLine
                y={goal}
                stroke="currentColor"
                strokeOpacity={0.6}
                strokeDasharray="5 4"
                label={{ value: `Goal ${goal} mo`, position: "insideTopLeft", fontSize: 11, fill: "currentColor" }}
              />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground mt-1">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: BAR }} aria-hidden /> Quarter end
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: BAR_TO_DATE }} aria-hidden /> Current quarter, to date
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0 w-4 border-t border-dashed border-foreground/60" aria-hidden /> {goal}-month goal
          </span>
        </div>

        {selected && (
          <div className="rounded-lg border p-4 mt-4">
            <div className="flex items-center justify-between gap-4">
              <p className="font-medium text-sm">
                Clients who ended in the 12 months to {selected.label}
                <span className="text-muted-foreground font-normal">
                  {" "}· {selected.endedCount} · avg {mo(selected.completedAvg)}
                </span>
              </p>
              <button onClick={() => setSelectedMonth(null)} className="text-sm text-muted-foreground hover:underline shrink-0">
                Close
              </button>
            </div>
            <ul className="mt-3 space-y-1 text-sm max-h-64 overflow-y-auto">
              {selected.ended.map((c, i) => (
                <li key={`${c.name}-${i}`} className="flex justify-between gap-4 border-b last:border-0 py-0.5">
                  <span className="truncate">{c.name}</span>
                  <span className="tabular-nums text-muted-foreground shrink-0">{c.months} mo</span>
                </li>
              ))}
              {selected.ended.length === 0 && <li className="text-muted-foreground">No clients ended in this window.</li>}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
