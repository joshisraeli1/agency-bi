"use client";

import { RANGES, type RangeKey } from "@/lib/sales-ranges";

import { useMemo, useState } from "react";
import Link from "next/link";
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
import { ArrowRight } from "lucide-react";
import { formatCurrency, formatMonth } from "@/lib/utils";
import { MEETING_KIND_LABEL } from "@/lib/analytics/conversation-kind-labels";
import {
  bucketDeals,
  bucketMeetings,
  GRAINS,
  GRAIN_UNIT,
  GRAIN_WINDOW_LABEL,
  type BookedMeetingLite,
  type CreatedDeal,
  type Grain,
} from "@/lib/analytics/period-buckets";


interface DealItem {
  name: string;
  amount: number;
}

/** One line in a period's drill-down: what it was, and a figure or date beside it. */
interface DrillItem {
  primary: string;
  secondary: string;
}

export interface SalesPersonSummary {
  slug: string;
  name: string;
  goalModel: "revenue" | "commission";
  currentMrr: number;
  lifetimeRevenue: number;
  activeDealCount: number;
  pipelineValue: number;
  window: { dealsCreated: number; dealsNetNew: number; dealsReengage: number; meetings: number; calls: number; emails: number };
  newRevenueDealsByLabel: Record<string, DealItem[]>;
  newRevenuePerMonth: { month: string; value: number }[];
  signed: number | null;
  signingTarget: number | null;
  activityWeeks: { label: string; calls: number; emails: number }[];
  /** Every counted HubSpot deal, bucketed client-side at the chosen grain. */
  createdDeals: CreatedDeal[];
  /** Every meeting booked in the last year, counted or not. */
  meetings: BookedMeetingLite[];
}

/** Row key for one person's share of a split series. */
const splitKey = (name: string, kind: "net_new" | "reengage") =>
  `${name} · ${kind === "net_new" ? "Net new" : "Re-engage"}`;

// One hue per person, fixed by position so a filter never repaints the others.
const SERIES = ["#ea580c", "#0d9488", "#7c3aed", "#b45309"];

const fmtWhen = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("en-AU", {
        day: "numeric",
        month: "short",
        hour: "numeric",
        minute: "2-digit",
      })
    : "no time set";

const dealItems = (deals: DealItem[] | undefined): DrillItem[] =>
  (deals ?? []).map((d) => ({ primary: d.name, secondary: formatCurrency(d.amount) }));

export function SalesTeamView({
  people,
  range,
  grain,
}: {
  people: SalesPersonSummary[];
  range: RangeKey;
  grain: Grain;
}) {
  const rangeLabel = RANGES.find((r) => r.key === range)!.label;
  const shown = people;
  const colourOf = (slug: string) => SERIES[people.findIndex((p) => p.slug === slug) % SERIES.length];

  // One row per month, one column per person, so the bars sit side by side and
  // the comparison is direct rather than a flick between two pages.
  const monthsOf = (key: "newRevenuePerMonth") => {
    const all = [...new Set(people.flatMap((p) => p[key].map((m) => m.month)))].sort().slice(-12);
    return all.map((month) => {
      const row: Record<string, string | number> = { label: formatMonth(month) };
      for (const p of shown) {
        row[p.name] = p[key].find((m) => m.month === month)?.value ?? 0;
      }
      return row;
    });
  };
  const revenueData = monthsOf("newRevenuePerMonth");

  // Deals and meetings bucketed at the grain picked at the top. Both people are
  // bucketed over the same periods, so the keys line up across the team.
  const dealBuckets = useMemo(
    () => new Map(people.map((p) => [p.slug, bucketDeals(p.createdDeals, grain)])),
    [people, grain]
  );
  const meetingBuckets = useMemo(
    () => new Map(people.map((p) => [p.slug, bucketMeetings(p.meetings, grain)])),
    [people, grain]
  );
  const splitData = (buckets: Map<string, { key: string; label: string; netNew: number; reengage: number }[]>) => {
    const periods = buckets.get(people[0]?.slug ?? "") ?? [];
    return periods.map(({ key, label }) => {
      const row: Record<string, string | number> = { key, label };
      for (const p of shown) {
        const b = buckets.get(p.slug)?.find((x) => x.key === key);
        row[p.name] = (b?.netNew ?? 0) + (b?.reengage ?? 0);
        row[splitKey(p.name, "net_new")] = b?.netNew ?? 0;
        row[splitKey(p.name, "reengage")] = b?.reengage ?? 0;
      }
      return row;
    });
  };
  const unit = GRAIN_UNIT[grain];

  // Weeks are keyed by label rather than date: both people are bucketed by the
  // same weekStart, so the labels line up across the team.
  const activityData = (key: "calls" | "emails") => {
    const labels = [...new Set(people.flatMap((p) => p.activityWeeks.map((w) => w.label)))];
    return labels.map((label) => {
      const row: Record<string, string | number> = { label };
      for (const p of shown) {
        row[p.name] = p.activityWeeks.find((w) => w.label === label)?.[key] ?? 0;
      }
      return row;
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-3xl font-bold">Sales</h1>
          <p className="text-muted-foreground mt-1">
            The team side by side. Pick a name for that person&apos;s full board — goals, pipeline,
            activity log, call outcomes and commission.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0 flex-wrap">
        <div className="flex items-center rounded-md border" role="group" aria-label="Timeframe">
          {RANGES.map((r, i) => (
            <Link
              key={r.key}
              href={`/sales?range=${r.key}&by=${grain}`}
              scroll={false}
              className={`px-3 py-1.5 text-sm ${
                r.key === range ? "bg-foreground text-background" : "hover:bg-muted"
              } ${i === 0 ? "rounded-l-md" : ""} ${i === RANGES.length - 1 ? "rounded-r-md" : ""}`}
            >
              {r.label}
            </Link>
          ))}
        </div>
        <div className="flex items-center rounded-md border" role="group" aria-label="Deals and meetings by">
          {GRAINS.map((g, i) => (
            <Link
              key={g.key}
              href={`/sales?range=${range}&by=${g.key}`}
              scroll={false}
              className={`px-3 py-1.5 text-sm ${
                g.key === grain ? "bg-foreground text-background" : "hover:bg-muted"
              } ${i === 0 ? "rounded-l-md" : ""} ${i === GRAINS.length - 1 ? "rounded-r-md" : ""}`}
            >
              {g.label}
            </Link>
          ))}
        </div>
        <div className="flex items-center rounded-md border">
          <span className="px-3 py-1.5 text-sm bg-foreground text-background rounded-l-md">All</span>
          {people.map((p, i) => (
            <Link
              key={p.slug}
              href={`/sales/${p.slug}?by=${grain}`}
              className={`px-3 py-1.5 text-sm hover:bg-muted ${
                i === people.length - 1 ? "rounded-r-md" : ""
              }`}
            >
              {p.name.split(" ")[0]}
            </Link>
          ))}
        </div>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        {shown.map((p) => (
          <Card key={p.slug}>
            <CardContent className="pt-6">
              <div className="flex items-center justify-between gap-2">
                <Link href={`/sales/${p.slug}`} className="group inline-flex items-center gap-2">
                  <span
                    className="h-2.5 w-2.5 rounded-full shrink-0"
                    style={{ background: colourOf(p.slug) }}
                    aria-hidden
                  />
                  <span className="font-medium group-hover:underline">{p.name}</span>
                  <ArrowRight className="h-3.5 w-3.5 opacity-0 group-hover:opacity-100 transition-opacity" />
                </Link>
                <span className="text-xs text-muted-foreground">
                  {p.goalModel === "commission" ? "Commission" : "Revenue"} targets
                </span>
              </div>
              <div className="grid grid-cols-2 gap-x-6 gap-y-3 mt-4 text-sm">
                <Stat label="Recurring revenue" value={formatCurrency(p.currentMrr)} />
                <Stat label="Pipeline" value={formatCurrency(p.pipelineValue)} />
                <Stat
                  label={`Deals created · ${rangeLabel}`}
                  value={String(p.window.dealsCreated)}
                  note={`${p.window.dealsNetNew} net new · ${p.window.dealsReengage} re-engage`}
                />
                <Stat label="Active deals" value={String(p.activeDealCount)} />
                <Stat label={`Meetings booked · ${rangeLabel}`} value={String(p.window.meetings)} />
                <Stat label={`Calls · ${rangeLabel}`} value={p.window.calls.toLocaleString()} />
                <Stat label={`Emails · ${rangeLabel}`} value={p.window.emails.toLocaleString()} />
                {p.signed !== null && (
                  <Stat
                    label="Clients signed"
                    value={`${p.signed} of ${p.signingTarget}`}
                    note="commission year"
                  />
                )}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      <TeamChart
        key={`deals-${grain}`}
        title="Deals created — the north star"
        note={`${GRAIN_WINDOW_LABEL[grain]}, by the day the HubSpot deal was created; each company counts once per ${unit}. Solid is net new; faded is re-engage, a company we'd had a real conversation or deal with over 30 days before.`}
        data={splitData(dealBuckets)}
        people={shown}
        colourOf={colourOf}
        split
        itemsOf={(p, key) =>
          (dealBuckets.get(p.slug)?.find((b) => b.key === key)?.deals ?? []).map((d) => ({
            primary: `${d.name} · ${MEETING_KIND_LABEL[d.kind]}`,
            secondary: d.amount ? formatCurrency(Math.round(d.amount)) : "no amount yet",
          }))
        }
      />

      <TeamChart
        key={`meetings-${grain}`}
        title="Meetings booked"
        note={`${GRAIN_WINDOW_LABEL[grain]}, on the day the meeting was booked. Net new and re-engage together, each company counted once per ${unit} — solid is net new, faded is re-engage. Follow-ups and kick-offs aren't counted but are listed when you click.`}
        data={splitData(meetingBuckets)}
        people={shown}
        colourOf={colourOf}
        split
        itemsOf={(p, key) =>
          (meetingBuckets.get(p.slug)?.find((b) => b.key === key)?.meetings ?? []).map((m) => ({
            primary: `${m.client ?? "No company attached"} · ${MEETING_KIND_LABEL[m.kind]}`,
            secondary: fmtWhen(m.scheduledFor),
          }))
        }
      />

      <TeamChart
        title="New revenue won"
        note="Monthly, ex-GST. Each person's own board carries their targets — the two are measured on different things, so no target is drawn here."
        data={revenueData}
        people={shown}
        colourOf={colourOf}
        itemsOf={(p, label) => dealItems(p.newRevenueDealsByLabel[label])}
        money
      />

      <TeamChart
        title="Calls logged"
        note="Weekly, last 12 weeks — dialler and hand-logged together. Each person's own board splits the two and carries the outcome mix."
        data={activityData("calls")}
        people={shown}
        colourOf={colourOf}
      />

      <TeamChart
        title="Emails sent"
        note="Weekly outbound email, last 12 weeks."
        data={activityData("emails")}
        people={shown}
        colourOf={colourOf}
      />
    </div>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div>
      <p className="text-muted-foreground text-xs">{label}</p>
      <p className="font-semibold tabular-nums">{value}</p>
      {note && <p className="text-muted-foreground text-xs">{note}</p>}
    </div>
  );
}

function TeamChart({
  title,
  note,
  data,
  people,
  colourOf,
  itemsOf,
  money = false,
  split = false,
}: {
  title: string;
  note: string;
  data: Record<string, string | number>[];
  people: SalesPersonSummary[];
  colourOf: (slug: string) => string;
  /** The records behind one person's bar, by the row's key (or label when it has none). Omitted where only counts are synced. */
  itemsOf?: (person: SalesPersonSummary, label: string) => DrillItem[];
  money?: boolean;
  /** Stack each person's bar as net new (solid) over re-engage (faded). */
  split?: boolean;
}) {
  // Clicking a bar opens that period for everyone, so the comparison stays the
  // point — the per-person boards are where a single person's detail lives.
  const [period, setPeriod] = useState<Record<string, string | number> | null>(null);
  const fmt = (v: number) =>
    money ? (Math.abs(v) >= 1000 ? `$${Math.round(v / 1000)}K` : `$${v}`) : String(v);
  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <CardTitle className="text-base">{title}</CardTitle>
          <div className="flex items-center gap-4 text-sm">
            {people.map((p) => (
              <span key={p.slug} className="inline-flex items-center gap-1.5">
                <span
                  className="h-2.5 w-2.5 rounded-sm shrink-0"
                  style={{ background: colourOf(p.slug) }}
                  aria-hidden
                />
                {p.name.split(" ")[0]}
              </span>
            ))}
          </div>
        </div>
        <p className="text-muted-foreground text-sm mt-1">
          {note} Click a bar to see {itemsOf ? "what's behind" : "both people for"} that period.
        </p>
      </CardHeader>
      <CardContent>
        <div className="h-[280px]">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} margin={{ top: 16, right: 16, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} opacity={0.35} />
              <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={12} />
              <YAxis tickFormatter={fmt} tickLine={false} axisLine={false} fontSize={12} width={54} />
              <Tooltip formatter={(v) => (money ? formatCurrency(Number(v ?? 0)) : String(v ?? 0))} />
              {people.flatMap((p) => {
                const open = (bar: unknown) => {
                  // Rows carry a period key where labels could repeat (weekly
                  // "1 Dec" vs daily "1 Dec"); fall back to the label otherwise.
                  const payload = (bar as { payload?: { key?: string; label?: string } })?.payload;
                  const row = data.find((d) => (payload?.key ? d.key === payload.key : d.label === payload?.label));
                  if (row) setPeriod(row);
                };
                if (!split) {
                  return [
                    <Bar
                      key={p.slug}
                      dataKey={p.name}
                      fill={colourOf(p.slug)}
                      radius={[4, 4, 0, 0]}
                      maxBarSize={34}
                      minPointSize={2}
                      cursor="pointer"
                      onClick={open}
                    />,
                  ];
                }
                return [
                  <Bar
                    key={`${p.slug}-new`}
                    dataKey={splitKey(p.name, "net_new")}
                    stackId={p.slug}
                    fill={colourOf(p.slug)}
                    maxBarSize={34}
                    cursor="pointer"
                    onClick={open}
                  />,
                  <Bar
                    key={`${p.slug}-re`}
                    dataKey={splitKey(p.name, "reengage")}
                    stackId={p.slug}
                    fill={colourOf(p.slug)}
                    fillOpacity={0.4}
                    radius={[4, 4, 0, 0]}
                    maxBarSize={34}
                    cursor="pointer"
                    onClick={open}
                  />,
                ];
              })}
            </BarChart>
          </ResponsiveContainer>
        </div>
        {period && (
          <div className="rounded-lg border p-4 mt-4">
            <div className="flex items-center justify-between gap-4">
              <p className="font-medium text-sm">
                {title} · {String(period.label)}
              </p>
              <button
                onClick={() => setPeriod(null)}
                className="text-sm text-muted-foreground hover:underline shrink-0"
              >
                Close
              </button>
            </div>
            <div className="mt-3 space-y-4 text-sm">
              {people.map((p) => {
                const items = itemsOf?.(p, String(period.key ?? period.label)) ?? [];
                return (
                  <div key={p.slug}>
                    <div className="flex justify-between gap-4">
                      <Link
                        href={`/sales/${p.slug}`}
                        className="inline-flex items-center gap-2 font-medium hover:underline"
                      >
                        <span
                          className="h-2.5 w-2.5 rounded-full shrink-0"
                          style={{ background: colourOf(p.slug) }}
                          aria-hidden
                        />
                        {p.name}
                      </Link>
                      <span className="tabular-nums font-medium">
                        {split &&
                          `${Number(period[splitKey(p.name, "net_new")] ?? 0)} net new · ${Number(
                            period[splitKey(p.name, "reengage")] ?? 0
                          )} re-engage · `}
                        {money
                          ? formatCurrency(Number(period[p.name] ?? 0))
                          : Number(period[p.name] ?? 0).toLocaleString()}
                      </span>
                    </div>
                    {items.length > 0 && (
                      <ul className="mt-1.5 ml-[18px] space-y-1">
                        {items.map((it, i) => (
                          <li key={i} className="flex justify-between gap-4 text-muted-foreground">
                            <span className="truncate">{it.primary}</span>
                            <span className="tabular-nums shrink-0">{it.secondary}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
