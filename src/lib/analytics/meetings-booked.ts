import { db } from "@/lib/db";
import { getConversationKinds, COUNTED_KINDS, type MeetingKind } from "./conversation-kinds";

export interface BookedMeeting {
  id: string;
  /** The HubSpot company the meeting is attached to; failing that, a deal's
   *  company or the attendees' email domain. Null only when none is known. */
  client: string | null;
  /** When it is scheduled to happen, null if HubSpot held no start time. */
  scheduledFor: string | null;
  outcome: string | null;
  upcoming: boolean;
  /** Net new / re-engage count as bookings; follow-ups and kick-offs are listed but not counted. */
  kind: MeetingKind;
  /** The company it was matched to — a chart counts each company once per period. */
  company: string | null;
  /** When it was booked (ISO): the day it counts on. */
  bookedAt: string;
}

export interface MeetingDay {
  date: string; // YYYY-MM-DD
  label: string; // "9 Sep"
  /** Net new + re-engage: the meetings that count as bookings. */
  booked: number;
  netNew: number;
  reengage: number;
  /** The meetings behind the bar: which client, and when it lands. The sync
   *  carries the associated company but never the title, attendees or notes. */
  meetings: BookedMeeting[];
}

export interface MeetingsBooked {
  days: MeetingDay[];
  total: number;
  netNew: number;
  reengage: number;
  /** Follow-ups and kick-offs in the window — listed, not counted. */
  notCounted: number;
  /** Counted meetings booked in the window that are still in the future. */
  upcoming: number;
  /** Days in the window on which at least one meeting was booked. */
  activeDays: number;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/**
 * Meetings booked per day, by the day they were BOOKED.
 *
 * A meeting set today for March is today's work, so it lands in today's column
 * rather than March's — the sync stamps the row with the creation date and
 * keeps the scheduled time in `status`, which is what `upcoming` reads.
 */
export async function getMeetingsBooked(
  days = 30,
  ownerId?: string
): Promise<MeetingsBooked> {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (days - 1));

  const [rows, kinds, dealCompanies] = await Promise.all([
    db.hubspotActivity.findMany({
      where: { type: "meeting", timestamp: { gte: start }, ...(ownerId ? { ownerId } : {}) },
      select: { id: true, timestamp: true, status: true, outcome: true, clientName: true, domain: true },
      orderBy: { timestamp: "asc" },
    }),
    getConversationKinds(),
    db.hubspotDeal.findMany({
      where: { domain: { not: null }, companyName: { not: null } },
      select: { domain: true, companyName: true },
      orderBy: { createDate: "desc" },
    }),
  ]);

  // A meeting HubSpot never tied to a company record still has its attendees'
  // email domain. Name it from a deal with that domain, else show the domain,
  // rather than "No company attached".
  const nameByDomain = new Map<string, string>();
  for (const d of dealCompanies) {
    if (!nameByDomain.has(d.domain!)) nameByDomain.set(d.domain!, d.companyName!.trim());
  }
  const companyLabel = (r: { clientName: string | null; domain: string | null }) =>
    r.clientName ?? (r.domain ? nameByDomain.get(r.domain) ?? r.domain : null);

  // Seed every day so a quiet day is a visible zero rather than a gap.
  const buckets = new Map<string, MeetingDay>();
  for (let i = 0; i < days; i++) {
    const d = new Date(start);
    d.setDate(d.getDate() + i);
    buckets.set(dayKey(d), {
      date: dayKey(d),
      label: `${d.getDate()} ${MONTHS[d.getMonth()]}`,
      booked: 0,
      netNew: 0,
      reengage: 0,
      meetings: [],
    });
  }

  const now = new Date();
  let upcoming = 0;
  for (const r of rows) {
    const bucket = buckets.get(dayKey(r.timestamp));
    if (!bucket) continue;
    const kind = kinds.meetingKind.get(r.id) ?? "net_new";
    const counted = COUNTED_KINDS.has(kind);
    if (counted) bucket.booked++;
    if (kind === "net_new") bucket.netNew++;
    if (kind === "reengage") bucket.reengage++;
    const scheduled = r.status ? new Date(r.status) : null;
    const valid = scheduled && !Number.isNaN(scheduled.getTime());
    const ahead = !!valid && scheduled! > now;
    if (ahead && counted) upcoming++;
    bucket.meetings.push({
      id: r.id,
      client: companyLabel(r),
      scheduledFor: valid ? scheduled!.toISOString() : null,
      outcome: r.outcome,
      upcoming: ahead,
      kind,
      company: kinds.meetingCompany.get(r.id) ?? null,
      bookedAt: r.timestamp.toISOString(),
    });
  }
  for (const b of buckets.values()) {
    b.meetings.sort((a, c) => (a.scheduledFor ?? "").localeCompare(c.scheduledFor ?? ""));
  }

  const out = [...buckets.values()];
  return {
    days: out,
    total: out.reduce((s, d) => s + d.booked, 0),
    netNew: out.reduce((s, d) => s + d.netNew, 0),
    reengage: out.reduce((s, d) => s + d.reengage, 0),
    notCounted: out.reduce((s, d) => s + d.meetings.length - d.booked, 0),
    upcoming,
    activeDays: out.filter((d) => d.booked > 0).length,
  };
}
