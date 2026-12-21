"use client";

import { useMemo, useState } from "react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CalendarCheck } from "lucide-react";
import {
  bucketMeetings,
  GRAIN_UNIT,
  GRAIN_WINDOW_LABEL,
  type BookedMeetingLite,
  type Grain,
  type MeetingBucket,
} from "@/lib/analytics/period-buckets";
import { MEETING_KIND_LABEL, KIND_COLOUR } from "@/lib/analytics/conversation-kind-labels";

const NET_NEW = KIND_COLOUR.net_new;
const REENGAGE = KIND_COLOUR.reengage;

const when = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("en-AU", {
        day: "numeric", month: "short", hour: "numeric", minute: "2-digit",
      })
    : "no start time set";

export function MeetingsBookedChart({
  meetings,
  upcoming,
  grain,
}: {
  meetings: BookedMeetingLite[];
  /** Counted meetings still ahead, across the whole synced window. */
  upcoming: number;
  grain: Grain;
}) {
  const days = useMemo(() => bucketMeetings(meetings, grain), [meetings, grain]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const selected: MeetingBucket | null = days.find((d) => d.key === selectedKey) ?? null;
  const total = days.reduce((s, d) => s + d.booked, 0);
  const netNew = days.reduce((s, d) => s + d.netNew, 0);
  const reengage = days.reduce((s, d) => s + d.reengage, 0);
  const notCounted = days.reduce((s, d) => s + d.meetings.filter((m) => m.kind !== "net_new" && m.kind !== "reengage").length, 0);
  const activeDays = days.filter((d) => d.booked > 0).length;
  const step = Math.max(1, Math.ceil(days.length / 15));
  const ticks = days.filter((_, i) => i % step === 0).map((d) => d.label);
  const unit = GRAIN_UNIT[grain];
  const pick = (bar: unknown) => {
    const key = (bar as { payload?: { key?: string } })?.payload?.key;
    if (key) setSelectedKey(key);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <CalendarCheck className="h-4 w-4" />
          Meetings Booked
        </CardTitle>
        <p className="text-muted-foreground text-sm mt-1">
          {GRAIN_WINDOW_LABEL[grain]}. Net new and re-engage meetings together, each company
          counted once per {unit}, on the day the meeting was booked, not the day it happens. Net new is a company
          with no real conversation before; re-engage is one last spoken to over 30 days earlier.
          Follow-ups (another meeting with the same company in the last 90 days) and kick-offs are
          not counted. Click a {unit} to see every meeting, counted or not.
        </p>
        <div className="flex flex-wrap gap-x-6 gap-y-1 mt-3 text-sm">
          <span>
            <span className="text-2xl font-semibold tabular-nums">{total}</span>
            <span className="text-muted-foreground ml-2">booked</span>
          </span>
          <span className="self-end inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: NET_NEW }} aria-hidden />
            {netNew} net new
          </span>
          <span className="self-end inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: REENGAGE }} aria-hidden />
            {reengage} re-engage
          </span>
          <span className="self-end text-muted-foreground">
            {notCounted > 0 && `${notCounted} follow-up/kick-off not counted · `}
            {upcoming} still ahead
            {activeDays > 0 && ` · ${(total / activeDays).toFixed(1)} per active ${unit}`}
          </span>
        </div>
      </CardHeader>
      <CardContent>
        <ResponsiveContainer width="100%" height={220}>
          <BarChart data={days} margin={{ top: 8, right: 12, bottom: 4, left: 4 }} barCategoryGap="16%">
            <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-muted" />
            <XAxis dataKey="label" ticks={ticks} tick={{ fontSize: 11 }} tickLine={false} interval={0} />
            <YAxis tick={{ fontSize: 11 }} tickLine={false} axisLine={false} allowDecimals={false} width={32} />
            <Tooltip
              cursor={{ fill: "currentColor", fillOpacity: 0.06 }}
              formatter={(v, name) => [String(v ?? 0), name === "netNew" ? "Net new" : "Re-engage"]}
              contentStyle={{ fontSize: 12, borderRadius: 8, border: "1px solid #e5e7eb" }}
            />
            <Bar
              dataKey="netNew"
              stackId="booked"
              fill={NET_NEW}
              maxBarSize={34}
              radius={[0, 0, 0, 0]}
              cursor="pointer"
              onClick={pick}
            />
            <Bar
              dataKey="reengage"
              stackId="booked"
              fill={REENGAGE}
              maxBarSize={34}
              radius={[3, 3, 0, 0]}
              cursor="pointer"
              onClick={pick}
            />
          </BarChart>
        </ResponsiveContainer>
        {selected && (
          <div className="rounded-lg border p-4 mt-4">
            <div className="flex items-center justify-between gap-4">
              <p className="font-medium text-sm">
                {grain === "day" ? "Booked on" : grain === "week" ? "Booked in the week of" : "Booked in"}{" "}
                {selected.label}
                <span className="text-muted-foreground font-normal">
                  {" "}
                  · {selected.netNew} net new · {selected.reengage} re-engage
                  {selected.meetings.length > selected.booked &&
                    ` · ${selected.meetings.length - selected.booked} not counted (follow-up, kick-off or same company)`}
                </span>
              </p>
              <button
                onClick={() => setSelectedKey(null)}
                className="text-sm text-muted-foreground hover:underline shrink-0"
              >
                Close
              </button>
            </div>
            <ul className="mt-3 space-y-1 text-sm">
              {selected.meetings.map((m) => (
                <li key={m.id} className="flex justify-between gap-4">
                  <span className={m.kind === "net_new" || m.kind === "reengage" ? "font-medium" : "text-muted-foreground"}>
                    {m.client ?? "Company unknown"}
                    <span
                      className="ml-2 text-xs"
                      style={{ color: m.kind === "net_new" ? NET_NEW : m.kind === "reengage" ? REENGAGE : undefined }}
                    >
                      {MEETING_KIND_LABEL[m.kind]}
                    </span>
                  </span>
                  <span className="text-muted-foreground shrink-0">
                    {when(m.scheduledFor)} · {m.outcome ?? (m.upcoming ? "upcoming" : "held")}
                  </span>
                </li>
              ))}
              {selected.meetings.length === 0 && (
                <li className="text-muted-foreground">No meetings booked this {unit}.</li>
              )}
            </ul>
            <p className="text-muted-foreground text-xs mt-3 pt-2 border-t">
              The company the meeting is attached to in HubSpot; where it has none, the company of
              a deal with the attendees&apos; email domain, or the domain itself. Titles and notes
              are not synced.
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
