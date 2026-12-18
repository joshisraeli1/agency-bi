/** Client-safe: the kinds and their labels, without the database loader. */
export type MeetingKind = "net_new" | "reengage" | "follow_up" | "kickoff";
export type DealKind = "net_new" | "reengage";

export const MEETING_KIND_LABEL: Record<MeetingKind, string> = {
  net_new: "Net new",
  reengage: "Re-engage",
  follow_up: "Follow-up",
  kickoff: "Kick-off",
};

/** The two series every split chart uses, so the colours mean the same thing everywhere. */
export const KIND_COLOUR = { net_new: "#0d9488", reengage: "#f59e0b" } as const;
