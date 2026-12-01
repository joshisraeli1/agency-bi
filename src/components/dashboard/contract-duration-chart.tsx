"use client";

import { useState } from "react";
import {
  LineChart,
  Line,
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

// Main measure in the strong blue; the secondary one in slate AND dashed, so
// the two never rely on colour alone. The goal is a neutral reference line.
const COMPLETED = "#2563eb";
const EXPECTED = "#64748b";

const mo = (v: number | null | undefined) => (v == null ? "—" : `${v} mo`);

function DurationTooltip({
  active,
  payload,
  goal,
}: {
  active?: boolean;
  payload?: { payload: ContractDurationPoint }[];
  goal: number;
}) {
  const p = payload?.[0]?.payload;
  if (!active || !p) return null;
  return (
    <div className="rounded-md border bg-background px-3 py-2 text-xs shadow-sm space-y-1 min-w-[230px]">
      <p className="font-medium">12 months to {p.label}</p>
      <div className="flex justify-between gap-6">
        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
          <span className="h-0.5 w-3" style={{ background: COMPLETED }} aria-hidden />
          Completed duration
        </span>
        <span className="tabular-nums font-medium">{mo(p.completedAvg)}</span>
      </div>
      <div className="flex justify-between gap-6 text-muted-foreground">
        <span className="pl-[18px]">Median · clients ended</span>
        <span className="tabular-nums">
          {mo(p.completedMedian)} · {p.endedCount}
        </span>
      </div>
      <div className="flex justify-between gap-6">
        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
          <span className="h-0 w-3 border-t-2 border-dashed" style={{ borderColor: EXPECTED }} aria-hidden />
          Expected lifetime
        </span>
        <span className="tabular-nums">{mo(p.expectedLifetime)}</span>
      </div>
      <p className="text-muted-foreground border-t pt-1">
        Goal {goal} mo · {p.activeCount} clients live · click for who ended
      </p>
    </div>
  );
}

export function ContractDurationChart({ data }: { data: ContractDuration }) {
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null);
  const { points, goal } = data;
  if (points.length === 0) return null;

  const latest = points[points.length - 1];
  const selected = points.find((p) => p.month === selectedMonth) ?? null;
  const beating = latest.completedAvg != null && latest.completedAvg > goal;
  const delta = latest.completedAvg != null ? Math.round((latest.completedAvg - goal) * 10) / 10 : null;
  const rows = points.map((p, i) => ({
    ...p,
    // Label only the last point of each line; the tooltip carries the rest.
    completedLabel: i === points.length - 1 ? mo(p.completedAvg) : "",
    expectedLabel: i === points.length - 1 ? mo(p.expectedLifetime) : "",
  }));
  const max = Math.max(goal, ...points.flatMap((p) => [p.completedAvg ?? 0, p.expectedLifetime ?? 0]));
  const step = points.length > 12 ? 3 : 2;
  const ticks = points.filter((_, i) => (points.length - 1 - i) % step === 0).map((p) => p.label);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <CalendarClock className="h-4 w-4" />
          Average Contract Duration
        </CardTitle>
        <p className="text-muted-foreground text-sm mt-1">
          How long clients stay, from their first recurring deal to their last. Each point covers the
          12 months before it. New clients don&apos;t pull the figure down: <strong>completed duration</strong>{" "}
          only counts clients once they&apos;ve left, at their full length, and <strong>expected
          lifetime</strong> (1 ÷ monthly client churn) treats live clients as at risk without scoring
          them on how new they are. One-offs and projects are excluded.
        </p>
        <p className="text-sm mt-2">
          <span className="text-2xl font-semibold tabular-nums">{mo(latest.completedAvg)}</span>
          <span className="text-muted-foreground ml-2">
            completed duration · goal {goal} mo ·{" "}
            <span className={beating ? "text-green-700 dark:text-green-400 font-medium" : "text-red-700 dark:text-red-400 font-medium"}>
              {beating ? "▲ beating by" : "▼ short by"} {delta != null ? Math.abs(delta) : "—"} mo
            </span>
          </span>
        </p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground mt-2">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-4" style={{ background: COMPLETED }} aria-hidden /> Completed duration (avg)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0 w-4 border-t-2 border-dashed" style={{ borderColor: EXPECTED }} aria-hidden /> Expected lifetime
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0 w-4 border-t border-dashed border-foreground/50" aria-hidden /> {goal}-month goal
          </span>
        </div>
      </CardHeader>
      <CardContent>
        <div
          className="h-[280px]"
          role="img"
          aria-label={`Average contract duration by month against a ${goal}-month goal; currently ${mo(latest.completedAvg)} completed and ${mo(latest.expectedLifetime)} expected`}
        >
          <ResponsiveContainer width="100%" height="100%">
            <LineChart
              data={rows}
              margin={{ top: 16, right: 56, bottom: 4, left: 0 }}
              onClick={(e) => {
                const m = (e as unknown as { activePayload?: { payload: ContractDurationPoint }[] })?.activePayload?.[0]?.payload?.month;
                if (m) setSelectedMonth((prev) => (prev === m ? null : m));
              }}
              style={{ cursor: "pointer" }}
            >
              <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-muted" />
              <XAxis dataKey="label" ticks={ticks} interval={0} tick={{ fontSize: 11 }} tickLine={false} />
              <YAxis
                domain={[0, Math.ceil((max + 1) / 3) * 3]}
                tickFormatter={(v: number) => `${v} mo`}
                tick={{ fontSize: 11 }}
                tickLine={false}
                axisLine={false}
                width={48}
              />
              <ReferenceLine
                y={goal}
                stroke="currentColor"
                strokeOpacity={0.5}
                strokeDasharray="4 4"
                label={{ value: `Goal ${goal} mo`, position: "insideBottomLeft", fontSize: 11, fill: "currentColor", opacity: 0.7 }}
              />
              <Tooltip content={<DurationTooltip goal={goal} />} cursor={{ stroke: "currentColor", strokeOpacity: 0.2 }} />
              <Line
                type="monotone"
                dataKey="expectedLifetime"
                name="Expected lifetime"
                stroke={EXPECTED}
                strokeWidth={2}
                strokeDasharray="6 4"
                dot={false}
                activeDot={{ r: 5 }}
                connectNulls
                isAnimationActive={false}
              >
                <LabelList dataKey="expectedLabel" position="right" fontSize={11} fill="currentColor" />
              </Line>
              <Line
                type="monotone"
                dataKey="completedAvg"
                name="Completed duration"
                stroke={COMPLETED}
                strokeWidth={2}
                dot={{ r: 3, fill: COMPLETED }}
                activeDot={{ r: 6 }}
                connectNulls
                isAnimationActive={false}
              >
                <LabelList dataKey="completedLabel" position="right" fontSize={11} fontWeight={600} fill="currentColor" />
              </Line>
            </LineChart>
          </ResponsiveContainer>
        </div>

        {selected && (
          <div className="rounded-lg border p-4 mt-4">
            <div className="flex items-center justify-between gap-4">
              <p className="font-medium text-sm">
                Clients who ended in the 12 months to {selected.label}
                <span className="text-muted-foreground font-normal">
                  {" "}· {selected.endedCount} · avg {mo(selected.completedAvg)} · median {mo(selected.completedMedian)}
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
