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
const touch = (id: string, type: string, at: string, domain: string): ActivityInput =>
  ({ id, type, at: d(at), domain, clientName: null, kickoff: null });
const deal = (id: string, at: string, domain: string | null, name: string): DealInput =>
  ({ id, at: d(at), domain, name, companyName: name });

const activities: ActivityInput[] = [
  // Cluey: a conversation in May 2025, nothing since, booked again Dec 2026.
  touch("cluey-call", "call", "2025-05-21", "clueylearning.com"),
  touch("cluey-reply", "email", "2025-05-22", "clueylearning.com"),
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
