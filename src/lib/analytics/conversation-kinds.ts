import { cache } from "react";
import { db } from "@/lib/db";

/**
 * Is a meeting (or a deal) a NEW conversation, a RE-ENGAGEMENT of an old one,
 * or just more of a conversation already under way?
 *
 * A raw count treats every calendar entry as a booking, so Lightspeed's
 * catch-up and kick-off — created a minute apart — read as two new meetings,
 * and DoorDash counted three times in a month. Michael also works old
 * relationships back to life (Cluey, Hnry) where Xavier, newly hired, books
 * only net-new; folding the two together hides which work produced what.
 *
 * Companies are keyed by the email domain of the people involved, because the
 * company records are not reliable ("Cluey" and "Cluey Learning" are separate
 * records; a third of meetings have no company at all).
 *
 * The rules, in order:
 *  - kickoff:   the title says kick-off/onboarding. A won client, not a sale.
 *  - follow_up: another meeting with the same company in the 90 days before.
 *  - reengage:  real history with the company, judged at COMPANY level for
 *               everyone — a company Michael spoke to and Xavier later books
 *               is a re-engagement for Xavier too. Real history means:
 *                 · a meeting, a connected call or a deal more than 30 days
 *                   before; or
 *                 · a reply received more than 90 days before. A recent reply
 *                   is usually the cold reply that led to this booking.
 *               Outbound email and calls with no outcome recorded (mostly
 *               unanswered dials) never count — every cold prospect has those.
 *  - net_new:   everything else, including a cold prospect who replied or took
 *               a call in the weeks leading up to the booking.
 */
import type { MeetingKind, DealKind } from "./conversation-kind-labels";
export type { MeetingKind, DealKind } from "./conversation-kind-labels";

/** A meeting or deal counts toward "booked" / "created" only if it is one of these. */
export const COUNTED_KINDS: ReadonlySet<string> = new Set(["net_new", "reengage"]);

const DAY = 24 * 60 * 60 * 1000;
const FOLLOW_UP_WINDOW = 90 * DAY;
const REENGAGE_GAP = 30 * DAY;
const REPLY_GAP = 90 * DAY;
const CONVERSATION_OUTCOMES = new Set(["Connected", "Meeting booked"]);

export interface ActivityInput {
  id: string;
  type: string; // meeting | email | call
  at: Date;
  domain: string | null;
  clientName: string | null;
  kickoff: boolean | null;
  /** Calls: the disposition label. Only a call that reached someone counts as history. */
  outcome?: string | null;
}

export interface DealInput {
  id: string;
  at: Date | null; // create date
  domain: string | null;
  name: string;
  companyName: string | null;
}

/** "MoleMap Australia & New Zealand Pty Ltd" → "molemapaustralianewzealand". */
function normaliseName(name: string | null | undefined): string | null {
  if (!name) return null;
  const n = name
    .toLowerCase()
    .replace(/\b(pty|ltd|limited|inc|group|holdings|co)\b/g, "")
    .replace(/[^a-z0-9]/g, "");
  return n.length >= 3 ? n : null;
}

export function classifyConversations(
  activities: ActivityInput[],
  deals: DealInput[]
): {
  meetingKind: Map<string, MeetingKind>;
  dealKind: Map<string, DealKind>;
  /** The company each meeting / deal was matched to, so a chart can count a company once. */
  meetingCompany: Map<string, string | null>;
  dealCompany: Map<string, string | null>;
} {
  // Names seen alongside a domain let a meeting or deal with only a name join
  // the same company — "Lightspeed" the company and lightspeedhq.com.
  const domainByName = new Map<string, string>();
  for (const a of activities) {
    const n = normaliseName(a.clientName);
    if (n && a.domain && !domainByName.has(n)) domainByName.set(n, a.domain);
  }
  for (const d of deals) {
    for (const n of [normaliseName(d.companyName), normaliseName(d.name)]) {
      if (n && d.domain && !domainByName.has(n)) domainByName.set(n, d.domain);
    }
  }
  const keyOf = (domain: string | null, ...names: (string | null)[]) => {
    if (domain) return domain;
    for (const raw of names) {
      const n = normaliseName(raw);
      if (n) return domainByName.get(n) ?? `name:${n}`;
    }
    return null;
  };

  // Every two-way touch, by company, oldest first.
  // `gap` is how old this touch must be to make a later meeting a re-engagement.
  type Touch = { at: number; meeting: boolean; id: string; gap: number };
  const touches = new Map<string, Touch[]>();
  const add = (key: string | null, t: Touch) => {
    if (!key) return;
    const list = touches.get(key) ?? [];
    list.push(t);
    touches.set(key, list);
  };
  const meetingKeys = new Map<string, string | null>();
  for (const a of activities) {
    // Calls and emails only carry a domain when they were two-way, so a domain
    // is the test; meetings always count.
    const key = a.type === "meeting" ? keyOf(a.domain, a.clientName) : a.domain;
    if (a.type === "meeting") meetingKeys.set(a.id, key);
    if (a.type === "meeting") {
      add(key, { at: a.at.getTime(), meeting: true, id: a.id, gap: REENGAGE_GAP });
    } else if (a.type === "call" && a.domain && CONVERSATION_OUTCOMES.has(a.outcome ?? "")) {
      add(key, { at: a.at.getTime(), meeting: false, id: a.id, gap: REENGAGE_GAP });
    } else if (a.type === "email" && a.domain) {
      add(key, { at: a.at.getTime(), meeting: false, id: a.id, gap: REPLY_GAP });
    }
  }
  const dealKeys = new Map<string, string | null>();
  for (const d of deals) {
    const key = keyOf(d.domain, d.companyName, d.name);
    dealKeys.set(d.id, key);
    if (d.at) add(key, { at: d.at.getTime(), meeting: false, id: d.id, gap: REENGAGE_GAP });
  }

  const meetingKind = new Map<string, MeetingKind>();
  for (const a of activities) {
    if (a.type !== "meeting") continue;
    if (a.kickoff) {
      meetingKind.set(a.id, "kickoff");
      continue;
    }
    const key = meetingKeys.get(a.id);
    const at = a.at.getTime();
    const history = key ? touches.get(key) ?? [] : [];
    // Two meetings with one company booked in the same minute (Lightspeed's
    // catch-up and kick-off) are one booking: the later id reads as the follow-up.
    const followUp = history.some(
      (t) =>
        t.meeting &&
        t.id !== a.id &&
        (t.at < at || (t.at === at && t.id < a.id)) &&
        t.at >= at - FOLLOW_UP_WINDOW
    );
    if (followUp) {
      meetingKind.set(a.id, "follow_up");
      continue;
    }
    const reengage = history.some((t) => t.id !== a.id && t.at < at - t.gap);
    meetingKind.set(a.id, reengage ? "reengage" : "net_new");
  }

  const dealKind = new Map<string, DealKind>();
  for (const d of deals) {
    const key = dealKeys.get(d.id);
    if (!d.at || !key) {
      dealKind.set(d.id, "net_new");
      continue;
    }
    const at = d.at.getTime();
    const history = touches.get(key) ?? [];
    dealKind.set(d.id, history.some((t) => t.id !== d.id && t.at < at - t.gap) ? "reengage" : "net_new");
  }

  return { meetingKind, dealKind, meetingCompany: meetingKeys, dealCompany: dealKeys };
}

/** Classification for every synced meeting and deal, once per render. */
export const getConversationKinds = cache(async () => {
  const [activities, deals] = await Promise.all([
    db.hubspotActivity.findMany({
      where: { OR: [{ type: "meeting" }, { domain: { not: null } }] },
      select: { id: true, type: true, timestamp: true, domain: true, clientName: true, kickoff: true, outcome: true },
    }),
    db.hubspotDeal.findMany({
      select: { id: true, createDate: true, domain: true, name: true, companyName: true },
    }),
  ]);
  return classifyConversations(
    activities.map((a) => ({ ...a, at: a.timestamp })),
    deals.map((d) => ({ ...d, at: d.createDate }))
  );
});
