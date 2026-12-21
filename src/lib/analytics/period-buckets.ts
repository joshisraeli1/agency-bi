/**
 * Daily / weekly / monthly buckets for the deals-created and meetings-booked
 * charts. Client-safe (no database), so a chart can re-bucket when the grain
 * toggle changes without a round trip.
 *
 * Every bucket counts a company ONCE: two deals or two counted meetings with
 * the same company in one period are one piece of work, not two. The records
 * behind the bar are all still listed when it is clicked.
 */
import type { DealKind, MeetingKind } from "./conversation-kind-labels";

export type Grain = "day" | "week" | "month";

export const GRAINS: { key: Grain; label: string }[] = [
  { key: "day", label: "Daily" },
  { key: "week", label: "Weekly" },
  { key: "month", label: "Monthly" },
];

/** How many periods each grain shows: 30 days, 12 weeks, 12 months. */
export const GRAIN_PERIODS: Record<Grain, number> = { day: 30, week: 12, month: 12 };

export const GRAIN_WINDOW_LABEL: Record<Grain, string> = {
  day: "Daily, last 30 days",
  week: "Weekly, last 12 weeks (Monday start)",
  month: "Monthly, last 12 months",
};

export const GRAIN_UNIT: Record<Grain, string> = { day: "day", week: "week", month: "month" };

export function isGrain(v: unknown): v is Grain {
  return v === "day" || v === "week" || v === "month";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** The start of the period a date falls in, as a key, plus its axis label. */
function periodOf(date: Date, grain: Grain): { key: string; label: string } {
  if (grain === "month") {
    return {
      key: `${date.getFullYear()}-${pad(date.getMonth() + 1)}`,
      label: `${MONTHS[date.getMonth()]} ${date.getFullYear()}`,
    };
  }
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  if (grain === "week") d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return { key: ymd(d), label: `${d.getDate()} ${MONTHS[d.getMonth()]}` };
}

/** Every period in the window, oldest first, so a quiet one shows as zero. */
export function periodsFor(grain: Grain, now = new Date()): { key: string; label: string }[] {
  const n = GRAIN_PERIODS[grain];
  const out: { key: string; label: string }[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (grain === "day") d.setDate(d.getDate() - i);
    else if (grain === "week") d.setDate(d.getDate() - i * 7);
    else d.setMonth(d.getMonth() - i, 1);
    out.push(periodOf(d, grain));
  }
  return out;
}

/** Count distinct companies; a record with no company is its own. */
function distinct<T>(items: T[], companyOf: (t: T) => string | null | undefined, idOf: (t: T, i: number) => string) {
  return new Set(items.map((t, i) => companyOf(t) ?? `#${idOf(t, i)}`)).size;
}

// ---------------------------------------------------------------------------
// Deals created
// ---------------------------------------------------------------------------

export interface CreatedDeal {
  name: string;
  amount: number;
  createdAt: string; // ISO
  kind: DealKind;
  /** The company the deal was matched to (email domain, else normalised name). */
  company: string | null;
}

export interface DealBucket {
  key: string;
  label: string;
  netNew: number;
  reengage: number;
  deals: CreatedDeal[];
}

export function bucketDeals(deals: CreatedDeal[], grain: Grain, now = new Date()): DealBucket[] {
  const periods = periodsFor(grain, now);
  const byKey = new Map(periods.map((p) => [p.key, [] as CreatedDeal[]]));
  for (const d of deals) {
    const list = byKey.get(periodOf(new Date(d.createdAt), grain).key);
    if (list) list.push(d);
  }
  return periods.map((p) => {
    const list = byKey.get(p.key)!;
    // A company re-engaged and also logged as net new in one period counts once,
    // as net new — the fresher of the two.
    const netNewCos = new Set(list.filter((d) => d.kind === "net_new").map((d, i) => d.company ?? `#n${i}${d.name}`));
    const reCos = new Set(
      list
        .filter((d) => d.kind === "reengage")
        .map((d, i) => d.company ?? `#r${i}${d.name}`)
        .filter((c) => !netNewCos.has(c))
    );
    return {
      key: p.key,
      label: p.label,
      netNew: netNewCos.size,
      reengage: reCos.size,
      deals: [...list].sort((a, b) => a.kind.localeCompare(b.kind) || b.amount - a.amount),
    };
  });
}

// ---------------------------------------------------------------------------
// Meetings booked
// ---------------------------------------------------------------------------

export interface BookedMeetingLite {
  id: string;
  client: string | null;
  company: string | null;
  bookedAt: string; // ISO — when it was booked, which is the day it counts on
  scheduledFor: string | null;
  outcome: string | null;
  upcoming: boolean;
  kind: MeetingKind;
}

export interface MeetingBucket {
  key: string;
  label: string;
  /** Net new + re-engage, one per company. */
  booked: number;
  netNew: number;
  reengage: number;
  /** Every meeting in the period, counted or not. */
  meetings: BookedMeetingLite[];
}

export function bucketMeetings(meetings: BookedMeetingLite[], grain: Grain, now = new Date()): MeetingBucket[] {
  const periods = periodsFor(grain, now);
  const byKey = new Map(periods.map((p) => [p.key, [] as BookedMeetingLite[]]));
  for (const m of meetings) {
    const list = byKey.get(periodOf(new Date(m.bookedAt), grain).key);
    if (list) list.push(m);
  }
  return periods.map((p) => {
    const list = byKey.get(p.key)!;
    const netNewList = list.filter((m) => m.kind === "net_new");
    const netNewCos = new Set(netNewList.map((m) => m.company ?? `#${m.id}`));
    const reList = list.filter((m) => m.kind === "reengage" && !netNewCos.has(m.company ?? `#${m.id}`));
    const netNew = distinct(netNewList, (m) => m.company, (m) => m.id);
    const reengage = distinct(reList, (m) => m.company, (m) => m.id);
    return {
      key: p.key,
      label: p.label,
      booked: netNew + reengage,
      netNew,
      reengage,
      meetings: [...list].sort((a, b) => (a.scheduledFor ?? "").localeCompare(b.scheduledFor ?? "")),
    };
  });
}
