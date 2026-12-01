import { db } from "@/lib/db";
import { getExcludedClientIds } from "./excluded-clients";
import { DOWNSELL_DEAL_SELECT, getDownsellResolution, windowKeys } from "./downsells";
import { isOneOff, isProject, normalize } from "./upsells";

/** The year's goal: clients should stay longer than this on average. */
export const CONTRACT_DURATION_GOAL_MONTHS = 9;

export interface EndedClient {
  name: string;
  start: string; // yyyy-MM
  end: string; // yyyy-MM, first month not billed
  months: number;
}

export interface ContractDurationPoint {
  month: string; // yyyy-MM
  label: string; // "Dec 26"
  /** Mean months from first start to final churn, for clients who ended in the 12 months to this one. */
  completedAvg: number | null;
  completedMedian: number | null;
  endedCount: number;
  /** 1 ÷ average monthly client churn rate over the same 12 months. */
  expectedLifetime: number | null;
  activeCount: number;
  ended: EndedClient[];
}

export interface ContractDuration {
  goal: number;
  points: ContractDurationPoint[];
}

const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
const monthsBetween = (a: string, b: string) => {
  const [ay, am] = a.split("-").map(Number);
  const [by, bm] = b.split("-").map(Number);
  return (by - ay) * 12 + (bm - am);
};
const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * How long clients stay, tracked month by month.
 *
 * A client's lifetime runs from the start of its first recurring deal to the
 * churn of its last (downsell chains are one continuous client). One-offs and
 * projects are left out: they end by design and would read as instant churn.
 *
 * New clients are why this does not average "tenure so far": a client signed
 * last month would count as one month and drag the figure down for reasons
 * that say nothing about retention. Instead:
 *  - Completed duration: only clients whose relationship has ENDED count, at
 *    their full length. New clients wait until they actually leave.
 *  - Expected lifetime: 1 ÷ monthly client churn rate. Every live client is
 *    counted as at risk, but none is scored on how new it is.
 * Both use a trailing 12-month window, so one month's departures don't swing it.
 */
export async function getContractDuration(monthsBack = 18): Promise<ContractDuration> {
  const [excludedIds, downsells, deals] = await Promise.all([
    getExcludedClientIds(),
    getDownsellResolution(),
    db.hubspotDeal.findMany({
      where: { OR: [{ stage: "closed_won" }, { churnDate: { not: null } }] },
      select: { ...DOWNSELL_DEAL_SELECT, companyName: true },
    }),
  ]);
  const now = new Date();
  const cur = monthKey(now);

  const clients = new Map<string, { name: string; start: string; end: string | null }>();
  for (const d of deals) {
    if (downsells.heldOutIds.has(d.id)) continue;
    if (isOneOff(d) || isProject(d)) continue;
    const clientId = d.clientId ?? downsells.inheritedClientId.get(d.id) ?? null;
    if (clientId && excludedIds.has(clientId)) continue;
    const key = clientId ?? (d.companyName ? `name:${normalize(d.companyName)}` : `deal:${d.id}`);
    const { churnKey } = windowKeys(d, downsells);
    const lifecycleStart = downsells.lifecycleStartByDeal.get(d.id);
    const startKey = lifecycleStart ? monthKey(lifecycleStart) : windowKeys(d, downsells).startKey;
    if (!startKey || startKey > cur) continue;
    if (churnKey && churnKey <= startKey) continue;
    const end = churnKey && churnKey <= cur ? churnKey : null; // null = still live
    const existing = clients.get(key);
    if (!existing) {
      clients.set(key, { name: d.companyName || d.name, start: startKey, end });
      continue;
    }
    if (startKey < existing.start) existing.start = startKey;
    // Live if ANY of its deals is live; otherwise it ended with its last deal.
    if (existing.end !== null) existing.end = end === null ? null : end > existing.end ? end : existing.end;
  }
  const all = [...clients.values()];
  const liveAt = (m: string) => all.filter((c) => c.start <= m && (!c.end || c.end > m)).length;

  const points: ContractDurationPoint[] = [];
  for (let i = monthsBack - 1; i >= 0; i--) {
    const at = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const m = monthKey(at);
    const from = monthKey(new Date(at.getFullYear(), at.getMonth() - 11, 1));
    const ended = all
      .filter((c) => c.end && c.end >= from && c.end <= m)
      .map((c) => ({ name: c.name, start: c.start, end: c.end!, months: monthsBetween(c.start, c.end!) }))
      .sort((a, b) => b.months - a.months);
    const lengths = ended.map((e) => e.months).sort((a, b) => a - b);
    let liveSum = 0;
    for (let j = 0; j < 12; j++) liveSum += liveAt(monthKey(new Date(at.getFullYear(), at.getMonth() - j, 1)));
    const monthlyChurn = liveSum > 0 ? ended.length / liveSum : 0;
    points.push({
      month: m,
      label: at.toLocaleDateString("en-AU", { month: "short", year: "2-digit" }),
      completedAvg: lengths.length ? round1(lengths.reduce((s, x) => s + x, 0) / lengths.length) : null,
      completedMedian: lengths.length
        ? lengths.length % 2
          ? lengths[(lengths.length - 1) / 2]
          : (lengths[lengths.length / 2 - 1] + lengths[lengths.length / 2]) / 2
        : null,
      endedCount: ended.length,
      expectedLifetime: monthlyChurn > 0 ? round1(1 / monthlyChurn) : null,
      activeCount: liveAt(m),
      ended,
    });
  }
  return { goal: CONTRACT_DURATION_GOAL_MONTHS, points };
}
