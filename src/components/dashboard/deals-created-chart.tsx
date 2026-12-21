"use client";

import { useMemo, useState } from "react";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Briefcase } from "lucide-react";
import { formatCurrency } from "@/lib/utils";
import { KIND_COLOUR, MEETING_KIND_LABEL } from "@/lib/analytics/conversation-kind-labels";
import {
  bucketDeals,
  GRAIN_UNIT,
  GRAIN_WINDOW_LABEL,
  type CreatedDeal,
  type DealBucket,
  type Grain,
} from "@/lib/analytics/period-buckets";

/**
 * Deals created — the north star — net new vs re-engaged companies, at the
 * grain chosen at the top of the page. Counted from HubSpot deals, one per
 * company per period.
 */
export function DealsCreatedChart({ deals, grain }: { deals: CreatedDeal[]; grain: Grain }) {
  const buckets = useMemo(() => bucketDeals(deals, grain), [deals, grain]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const selected: DealBucket | null = buckets.find((b) => b.key === selectedKey) ?? null;
  const netNew = buckets.reduce((s, w) => s + w.netNew, 0);
  const reengage = buckets.reduce((s, w) => s + w.reengage, 0);
  const unit = GRAIN_UNIT[grain];
  const step = Math.max(1, Math.ceil(buckets.length / 15));
  const ticks = buckets.filter((_, i) => i % step === 0).map((b) => b.label);
  const pick = (bar: unknown) => {
    const key = (bar as { payload?: { key?: string } })?.payload?.key;
    if (key) setSelectedKey(key);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Briefcase className="h-4 w-4" />
          Deals Created
        </CardTitle>
        <p className="text-muted-foreground text-sm mt-1">
          {GRAIN_WINDOW_LABEL[grain]}, by the day the HubSpot deal was created. Each company counts
          once per {unit}. Re-engage means the company had a real conversation or deal with us more
          than 30 days before. Click a {unit} to see the deals.
        </p>
        <div className="flex flex-wrap gap-x-6 gap-y-1 mt-3 text-sm">
          <span>
            <span className="text-2xl font-semibold tabular-nums">{netNew + reengage}</span>
            <span className="text-muted-foreground ml-2">created</span>
          </span>
          <span className="self-end inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: KIND_COLOUR.net_new }} aria-hidden />
            {netNew} net new
          </span>
          <span className="self-end inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: KIND_COLOUR.reengage }} aria-hidden />
            {reengage} re-engage
          </span>
        </div>
      </CardHeader>
      <CardContent>
        <ResponsiveContainer width="100%" height={220}>
          <BarChart data={buckets} margin={{ top: 8, right: 12, bottom: 4, left: 4 }} barCategoryGap="16%">
            <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-muted" />
            <XAxis dataKey="label" ticks={ticks} interval={0} tick={{ fontSize: 11 }} tickLine={false} />
            <YAxis tick={{ fontSize: 11 }} tickLine={false} axisLine={false} allowDecimals={false} width={32} />
            <Tooltip
              cursor={{ fill: "currentColor", fillOpacity: 0.06 }}
              formatter={(v, name) => [String(v ?? 0), name === "netNew" ? "Net new" : "Re-engage"]}
              labelFormatter={(l) => (grain === "week" ? `Week of ${l}` : String(l))}
              contentStyle={{ fontSize: 12, borderRadius: 8, border: "1px solid #e5e7eb" }}
            />
            <Bar dataKey="netNew" stackId="deals" fill={KIND_COLOUR.net_new} maxBarSize={34} cursor="pointer" onClick={pick} />
            <Bar
              dataKey="reengage"
              stackId="deals"
              fill={KIND_COLOUR.reengage}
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
                {grain === "week" ? `Week of ${selected.label}` : selected.label}
                <span className="text-muted-foreground font-normal">
                  {" "}· {selected.netNew} net new · {selected.reengage} re-engage
                </span>
              </p>
              <button onClick={() => setSelectedKey(null)} className="text-sm text-muted-foreground hover:underline shrink-0">
                Close
              </button>
            </div>
            <ul className="mt-3 space-y-1 text-sm">
              {selected.deals.map((d, i) => (
                <li key={i} className="flex justify-between gap-4">
                  <span className="font-medium">
                    {d.name}
                    <span className="ml-2 text-xs" style={{ color: KIND_COLOUR[d.kind] }}>
                      {MEETING_KIND_LABEL[d.kind]}
                    </span>
                  </span>
                  <span className="text-muted-foreground tabular-nums shrink-0">
                    {d.amount ? formatCurrency(Math.round(d.amount)) : "no amount yet"}
                  </span>
                </li>
              ))}
              {selected.deals.length === 0 && <li className="text-muted-foreground">No deals created this {unit}.</li>}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
