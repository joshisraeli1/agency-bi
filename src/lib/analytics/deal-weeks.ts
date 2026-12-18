import { weekStart, dayKey } from "./sales-activity";
import type { DealWeek } from "@/components/dashboard/weekly-deals-chart";
import type { DealKind } from "./conversation-kind-labels";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Deals created, bucketed into the last `weeks` Monday-start weeks (the same
 * weeks the calls and emails charts use), split net new / re-engage. Every
 * week is seeded so a quiet week shows as zero rather than a gap.
 */
export function bucketDealWeeks(
  deals: { name: string; amount: number; createdAt: string; kind: DealKind }[],
  weeks = 12
): DealWeek[] {
  const first = weekStart(new Date());
  first.setDate(first.getDate() - (weeks - 1) * 7);
  const out = new Map<string, DealWeek>();
  for (let i = 0; i < weeks; i++) {
    const d = new Date(first);
    d.setDate(d.getDate() + i * 7);
    out.set(dayKey(d), { label: `${d.getDate()} ${MONTHS[d.getMonth()]}`, netNew: 0, reengage: 0, deals: [] });
  }
  for (const deal of deals) {
    const w = out.get(dayKey(weekStart(new Date(deal.createdAt))));
    if (!w) continue;
    if (deal.kind === "reengage") w.reengage++;
    else w.netNew++;
    w.deals.push({ name: deal.name, amount: Math.round(deal.amount), kind: deal.kind });
  }
  for (const w of out.values()) w.deals.sort((a, b) => a.kind.localeCompare(b.kind) || b.amount - a.amount);
  return [...out.values()];
}
