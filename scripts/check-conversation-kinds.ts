/**
 * Unit check for classifyConversations — the cases that prompted it.
 * Run: npx tsx scripts/check-conversation-kinds.ts
 */
import { config } from "dotenv";
config({ path: ".env.local" });
import type { ActivityInput, DealInput } from "../src/lib/analytics/conversation-kinds";

const d = (s: string) => new Date(`${s}T03:00:00Z`);
const mtg = (id: string, at: string, domain: string | null, clientName: string | null = null, kickoff = false): ActivityInput =>
  ({ id, type: "meeting", at: d(at), domain, clientName, kickoff });
const touch = (id: string, type: string, at: string, domain: string, outcome: string | null = null): ActivityInput =>
  ({ id, type, at: d(at), domain, clientName: null, kickoff: null, outcome });
const deal = (id: string, at: string, domain: string | null, name: string): DealInput =>
  ({ id, at: d(at), domain, name, companyName: name });

const activities: ActivityInput[] = [
  // Cluey: a call (no outcome logged) and replies in May 2025, booked again Dec 2026.
  touch("cluey-call", "call", "2025-05-21", "clueylearning.com"),
  touch("cluey-reply", "email", "2025-05-22", "clueylearning.com"),
  // MoleMap: one cold reply in October led to the booking — net new.
  touch("mm-reply", "email", "2026-10-04", "molemap.net.au"),
  mtg("mm-mtg", "2026-11-30", "molemap.net.au"),
  // nbn: a single unanswered dial in August — net new.
  touch("nbn-call", "call", "2026-08-04", "nbnco.com.au"),
  mtg("nbn-mtg", "2026-12-05", "nbnco.com.au"),
  // UniSuper: connected calls in October — re-engage.
  touch("uni-call", "call", "2026-10-13", "unisuper.com.au", "Connected"),
  mtg("uni-mtg", "2026-12-16", "unisuper.com.au"),
  // Lawpath: Michael's meeting in May, booked by Xavier in Dec — re-engage for Xavier too.
  mtg("lp-old", "2026-05-12", "lawpath.com.au"),
  mtg("lp-xavier", "2026-12-08", "lawpath.com.au"),
  mtg("cluey-mtg", "2026-12-17", "clueylearning.com"),
  // Lightspeed: first meeting, then a catch-up and a kick-off a minute apart.
  mtg("ls-1", "2026-12-10", "lightspeedhq.com", "Lightspeed"),
  mtg("ls-catchup", "2026-12-14", "lightspeedhq.com"),
  mtg("ls-kickoff", "2026-12-14", "lightspeedhq.com", null, true),
  // DoorDash: net-new, then repeat meetings.
  mtg("dd-1", "2026-11-12", "doordash.com"),
  mtg("dd-2", "2026-11-23", "doordash.com"),
  mtg("dd-3", "2026-12-01", "doordash.com"),
  // Cold prospect who replied a week before booking: still net new.
  touch("bell-reply", "email", "2026-12-08", "bellroy.com"),
  mtg("bell-mtg", "2026-12-15", "bellroy.com"),
  // No domain: matched by name to a deal that has one.
  mtg("klook-mtg", "2026-12-16", null, "Klook"),
];
const deals: DealInput[] = [
  deal("ls-deal", "2026-09-20", "lightspeedhq.com", "Lightspeed"),
  deal("dd-deal", "2026-11-11", "doordash.com", "DoorDash"),
  deal("cluey-deal", "2026-12-17", "clueylearning.com", "Cluey Learning"),
  deal("klook-old", "2023-10-11", "klook.com", "Klook"),
  deal("klook-new", "2026-12-10", "klook.com", "Klook"),
  deal("bell-deal", "2026-12-15", "bellroy.com", "Bellroy"),
];

async function main() {
const { classifyConversations } = await import("../src/lib/analytics/conversation-kinds");
const { meetingKind, dealKind } = classifyConversations(activities, deals);

const expect: [string, string | undefined, string][] = [
  ["Cluey meeting", meetingKind.get("cluey-mtg"), "reengage"],
  ["Cluey deal", dealKind.get("cluey-deal"), "reengage"],
  ["Lightspeed first meeting (deal open since Sep)", meetingKind.get("ls-1"), "reengage"],
  ["Lightspeed catch-up", meetingKind.get("ls-catchup"), "follow_up"],
  ["Lightspeed kick-off", meetingKind.get("ls-kickoff"), "kickoff"],
  ["DoorDash first meeting", meetingKind.get("dd-1"), "net_new"],
  ["DoorDash second", meetingKind.get("dd-2"), "follow_up"],
  ["DoorDash third", meetingKind.get("dd-3"), "follow_up"],
  ["DoorDash deal", dealKind.get("dd-deal"), "net_new"],
  ["Bellroy meeting after a fresh reply", meetingKind.get("bell-mtg"), "net_new"],
  ["Bellroy deal", dealKind.get("bell-deal"), "net_new"],
  ["Klook meeting, no domain, name-matched", meetingKind.get("klook-mtg"), "reengage"],
  ["Klook deal (2023 deal before it)", dealKind.get("klook-new"), "reengage"],
  ["MoleMap after a recent cold reply", meetingKind.get("mm-mtg"), "net_new"],
  ["nbn after one unanswered dial", meetingKind.get("nbn-mtg"), "net_new"],
  ["UniSuper after connected calls", meetingKind.get("uni-mtg"), "reengage"],
  ["Lawpath booked by Xavier after Michael's meeting", meetingKind.get("lp-xavier"), "reengage"],
];

let failed = 0;
for (const [label, got, want] of expect) {
  const ok = got === want;
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}: ${got} ${ok ? "" : `(want ${want})`}`);
}
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
}
main();
