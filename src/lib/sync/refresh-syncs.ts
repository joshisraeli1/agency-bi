/**
 * Reusable "refresh the dashboard's source data" syncs, shared by the in-app
 * Resync button (API route) and the CLI scripts:
 *  - syncHubspotDeals(): refresh the HubspotDeal table (drives revenue tiles +
 *    new/churn chart).
 *  - syncXeroPnl(): refresh Xero P&L Total Income (drives the Xero revenue
 *    charts).
 */
import { db } from "@/lib/db";
import { decryptJson, encryptJson } from "@/lib/encryption";
import { fetchPeriodPnl, fetchPnlByMonth, fetchRepeatingInvoices, recentCompleteQuarters, refreshToken } from "@/lib/integrations/xero";
import { buildClientIndex, isLinkableStage, resolveDealClient } from "./deal-client-link";
import { SALES_OWNER_IDS } from "@/lib/analytics/salespeople";

// ---------------------------------------------------------------------------
// HubSpot deals
// ---------------------------------------------------------------------------

const HUBSPOT_API = "https://api.hubapi.com";
const CONTENT_MACHINE_PIPELINE = "32895309";

const STAGE_LABELS: Record<string, string> = {
  "73380170": "Backburner",
  "98549656": "Re-engage in future",
  "73380171": "Interested",
  "73380172": "Very Warm",
  "143813234": "Contract out",
  "98068645": "Closed Won",
  "1367663138": "Current (Not Paying)",
  "1086044538": "Churned but still active",
  "73380176": "Legacy Urban Swan Sales",
  "114291350": "Churned",
};

function mapDealStage(stageId: string): string {
  const l = (STAGE_LABELS[stageId] ?? "").toLowerCase();
  if (l.includes("closed won")) return "closed_won";
  if (l.includes("contract out")) return "proposal";
  if (l.includes("very warm")) return "negotiation";
  if (l.includes("interested")) return "qualified";
  if (l.includes("churned")) return "churned";
  // "Current (Not Paying)" is a closed, zero-probability stage: the client has
  // stopped paying. It matched nothing above and fell through to "prospect",
  // which reads as a deal that was never won — so the revenue left the book
  // with no churn recorded against it. Checked before "re-engage" below,
  // because "Mighty Munch Re-engagement" sits in this stage and the name must
  // not decide the stage.
  if (l.includes("not paying")) return "churned";
  if (l.includes("backburner") || l.includes("re-engage")) return "backburner";
  if (l.includes("legacy")) return "legacy";
  return "prospect";
}

interface HubSpotResult { id: string; properties: Record<string, string | null> }
interface HubSpotPage { results: HubSpotResult[]; paging?: { next?: { after: string } } }
interface HubSpotOwner { id: string; email?: string; firstName?: string; lastName?: string }

async function hubspotGet<T>(path: string, token: string): Promise<T> {
  const res = await fetch(`${HUBSPOT_API}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`HubSpot ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json() as Promise<T>;
}

async function hubspotPost<T>(path: string, body: unknown, token: string): Promise<T> {
  const res = await fetch(`${HUBSPOT_API}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`HubSpot ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json() as Promise<T>;
}

function parseDate(v: string | null | undefined): Date | null {
  if (!v) return null;
  const d = new Date(v);
  return isNaN(d.getTime()) ? null : d;
}

/** HubSpot owner id -> display name, used to label deals and activity. */
async function loadOwnerNames(token: string): Promise<Map<string, string>> {
  const owners: HubSpotOwner[] = [];
  let after: string | undefined;
  do {
    const page = await hubspotGet<{ results: HubSpotOwner[]; paging?: { next?: { after: string } } }>(
      `/crm/v3/owners?limit=100${after ? `&after=${after}` : ""}`, token
    );
    owners.push(...page.results);
    after = page.paging?.next?.after;
  } while (after);
  const byId = new Map<string, string>();
  for (const o of owners) byId.set(o.id, [o.firstName, o.lastName].filter(Boolean).join(" ").trim() || o.email || o.id);
  return byId;
}

// Free-mail and our own domains name no company, so they never key a match.
const NON_COMPANY_DOMAINS = new Set([
  "swan.studio", "swanstudio.com.au", "urbanswan.com.au",
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com",
  "yahoo.com", "yahoo.com.au", "icloud.com", "me.com", "mac.com", "bigpond.com",
  "bigpond.net.au", "optusnet.com.au", "proton.me", "protonmail.com",
]);

/**
 * The company behind each object, as the email domain of its associated
 * contacts ("hnry.io") — the one company key that holds up in this account,
 * where company records are duplicated ("Cluey" and "Cluey Learning") or
 * missing altogether. Only the domain is kept, never a person's address.
 *
 * Batched: one association read and one contact read per 100 objects.
 */
async function loadContactDomains(
  object: "meetings" | "calls" | "emails" | "deals",
  ids: string[],
  token: string,
  /** Filled, if given, with the "Company name" typed on the first contact that
   *  has one — the company of a meeting nobody linked to a company record. */
  companies?: Map<string, string>
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (ids.length === 0) return out;
  try {
    const contactsByObject = new Map<string, string[]>();
    for (let i = 0; i < ids.length; i += 100) {
      const res = await hubspotPost<{ results?: { from: { id: string }; to?: { toObjectId: string | number }[] }[] }>(
        `/crm/v4/associations/${object}/contacts/batch/read`,
        { inputs: ids.slice(i, i + 100).map((id) => ({ id })) },
        token
      );
      for (const r of res.results ?? []) {
        contactsByObject.set(String(r.from.id), (r.to ?? []).map((t) => String(t.toObjectId)));
      }
    }
    const contactIds = [...new Set([...contactsByObject.values()].flat())];
    const domainByContact = new Map<string, string>();
    const companyByContact = new Map<string, string>();
    for (let i = 0; i < contactIds.length; i += 100) {
      const res = await hubspotPost<{ results?: { id: string; properties: Record<string, string | null> }[] }>(
        "/crm/v3/objects/contacts/batch/read",
        { inputs: contactIds.slice(i, i + 100).map((id) => ({ id })), properties: ["email", "company"] },
        token
      );
      for (const c of res.results ?? []) {
        const company = c.properties?.company?.trim();
        if (company) companyByContact.set(c.id, company);
        const domain = c.properties?.email?.split("@")[1]?.trim().toLowerCase().replace(/^www\./, "");
        if (domain && !NON_COMPANY_DOMAINS.has(domain)) domainByContact.set(c.id, domain);
      }
    }
    for (const [objectId, contacts] of contactsByObject) {
      const domain = contacts.map((c) => domainByContact.get(c)).find(Boolean);
      if (domain) out.set(objectId, domain);
      const company = contacts.map((c) => companyByContact.get(c)).find(Boolean);
      if (company && companies) companies.set(objectId, company);
    }
  } catch {
    // A missing domain degrades classification; it must never fail a sync.
  }
  return out;
}

/** A meeting whose title says it's onboarding a won client, not selling. */
const isKickoffTitle = (title: string | null | undefined) =>
  !!title && /\bkick[\s-]?off\b|\bonboarding\b/i.test(title);

export async function syncHubspotDeals(): Promise<{ inPipeline: number; upserted: number; removed: number; promoted: number }> {
  const token = process.env.HUBSPOT_ACCESS_TOKEN ?? "";
  if (!token) throw new Error("HUBSPOT_ACCESS_TOKEN not set");

  const ownerNameById = await loadOwnerNames(token);

  // Deals — fetch only the Content Machine pipeline via the search endpoint
  // (server-side filter). Avoids paging through all ~23k deals in the account.
  const properties = [
    "dealname", "amount", "amount__excl_gst_", "dealstage", "pipeline",
    "createdate", "closedate", "start_date", "churn_date", "hubspot_owner_id",
    "content_package_type", "package_description", "commission_type", "industry_type",
    "reasons_for_churn", "company_name", "outreach_source", "client_manager", "contract_terms",
    "hs_v2_date_entered_current_stage",
  ];
  const relevant: HubSpotResult[] = [];
  let after: string | undefined;
  do {
    const body: Record<string, unknown> = {
      filterGroups: [{ filters: [{ propertyName: "pipeline", operator: "EQ", value: CONTENT_MACHINE_PIPELINE }] }],
      properties,
      limit: 100,
    };
    if (after) body.after = after;
    const page = await hubspotPost<HubSpotPage>("/crm/v3/objects/deals/search", body, token);
    relevant.push(...page.results);
    after = page.paging?.next?.after;
  } while (after);

  const clients = await db.client.findMany({ select: { id: true, hubspotDealId: true }, where: { hubspotDealId: { not: null } } });
  const clientByDealId = new Map(clients.map((c) => [c.hubspotDealId!, c.id]));

  // Company associations are not the source of truth in this account — most
  // Content Machine deals have none, and some companies (e.g. "Blue Light Card")
  // exist only as a deal property. The team fills in the deal's "Company name",
  // and that is what ties a base deal to its upsells and downsells.
  const [allClients, allAliases] = await Promise.all([
    db.client.findMany({ select: { id: true, name: true } }),
    db.clientAlias.findMany({ select: { clientId: true, alias: true } }),
  ]);
  const clientIndex = buildClientIndex(allClients, allAliases);

  const dealDomains = await loadContactDomains("deals", relevant.map((d) => d.id), token);

  const now = new Date();
  const rows = relevant.map((deal) => {
    const p = deal.properties;
    const stageId = p.dealstage ?? "";
    const ownerId = p.hubspot_owner_id ?? null;
    const stage = mapDealStage(stageId);
    // Settled deals link by company_name (falling back to the legacy one-deal-per-
    // client field when it is blank or names no client we hold). Live deals keep
    // the legacy link untouched.
    const clientId = isLinkableStage(stage)
      ? resolveDealClient({
          dealId: deal.id,
          companyName: p.company_name,
          index: clientIndex,
          fallbackByDealId: clientByDealId,
        }).clientId
      : clientByDealId.get(deal.id) ?? null;
    return {
      id: deal.id,
      clientId,
      name: p.dealname ?? "(unnamed)",
      amount: p.amount ? parseFloat(p.amount) : null,
      amountExGst: p.amount__excl_gst_ ? parseFloat(p.amount__excl_gst_) : null,
      ownerId,
      ownerName: ownerId ? ownerNameById.get(ownerId) ?? null : null,
      stage,
      stageLabel: STAGE_LABELS[stageId] ?? stageId,
      pipeline: "Content Machine",
      createDate: parseDate(p.createdate),
      startDate: parseDate(p.start_date),
      closeDate: parseDate(p.closedate),
      churnDate: parseDate(p.churn_date),
      stageEnteredAt: parseDate(p.hs_v2_date_entered_current_stage),
      churnReason: p.reasons_for_churn ?? null,
      contentPackageType: p.content_package_type ?? null,
      companyName: p.company_name ?? null,
      outreachSource: p.outreach_source ?? null,
      packageDescription: p.package_description ?? null,
      clientManager: p.client_manager ?? null,
      contractTerms: p.contract_terms ?? null,
      commissionType: p.commission_type ?? null,
      industry: p.industry_type ?? null,
      domain: dealDomains.get(deal.id) ?? null,
      lastSyncedAt: now,
    };
  });

  // Upsert in parallel batches — sequential round-trips to the (remote) DB
  // dominate wall-clock otherwise (~150ms each × 868 deals).
  let upserted = 0;
  const CHUNK = 12;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const batch = rows.slice(i, i + CHUNK);
    await Promise.all(batch.map((data) => db.hubspotDeal.upsert({ where: { id: data.id }, create: data, update: data })));
    upserted += batch.length;
  }

  // Prune ghosts: Content Machine deals we hold that this fetch did NOT return
  // (deleted in HubSpot, or moved to another pipeline). Upsert alone never
  // removes them, so they linger forever and skew every deal-based analytic
  // (revenue, pipeline stages, divisions). The `relevant.length > 0` guard is
  // load-bearing: a transient empty/failed fetch must never delete the table.
  let removed = 0;
  if (relevant.length > 0) {
    const fetchedIds = rows.map((r) => r.id);
    const pruned = await db.hubspotDeal.deleteMany({
      where: { pipeline: "Content Machine", id: { notIn: fetchedIds } },
    });
    removed = pruned.count;
  }

  const promoted = await promoteWonProspects();

  return { inPipeline: relevant.length, upserted, removed, promoted };
}

/**
 * A client's `status` is written only when its record is first created, never
 * updated — so a client created while its deal was still in the pipeline stays
 * "prospect" forever, even after that deal closes won. Prospects are excluded
 * from every analytic (see excluded-clients.ts, plus direct `status: "prospect"`
 * filters in agency-kpis and advanced-analytics), so their live revenue silently
 * disappears from the dashboard.
 *
 * Deals are the source of truth, so reconcile against them each sync: a client
 * holding a live closed-won deal is not a prospect. Deliberately narrow — churn
 * transitions are derived elsewhere (the clients page computes them from deal
 * windows) and are left alone.
 */
async function promoteWonProspects(): Promise<number> {
  const stale = await db.client.findMany({
    where: {
      status: "prospect",
      hubspotDeals: { some: { stage: "closed_won", churnDate: null } },
    },
    select: { id: true, name: true },
  });
  if (stale.length === 0) return 0;

  await db.client.updateMany({
    where: { id: { in: stale.map((c) => c.id) } },
    data: { status: "active" },
  });
  console.log(`[sync] promoted ${stale.length} prospect(s) holding live closed-won deals: ${stale.map((c) => c.name).join(", ")}`);
  return stale.length;
}

// ---------------------------------------------------------------------------
// HubSpot sales activity (calls + emails)
// ---------------------------------------------------------------------------

/**
 * Owners whose activity we track. Michael is the only rep on a dashboard today;
 * add ids here to widen it without touching the sync itself.
 */
const TRACKED_ACTIVITY_OWNERS = SALES_OWNER_IDS;

/**
 * Calls and emails are counts only: timestamp, owner and direction, nothing
 * else — no subject, body or recipient ever leaves HubSpot. The one addition is
 * the COMPANY email domain ("hnry.io", never an address) on replies received
 * and on calls that reached someone, which is how a meeting is told apart as
 * net new or a re-engagement (see conversation-kinds.ts).
 *
 * Meetings are the one exception, and a deliberate one. A meetings-booked chart
 * that cannot say which client was booked is a dead end, so the ASSOCIATED
 * COMPANY is carried across — structured data naming the client, not the
 * meeting's free-text title, which also holds attendee names and agendas.
 */
const ACTIVITY_SOURCES = [
  { type: "call", object: "calls", properties: ["hs_timestamp", "hubspot_owner_id", "hs_call_direction", "hs_call_status", "hs_call_duration", "hs_call_from_number", "hs_call_source", "hs_call_disposition"] },
  { type: "email", object: "emails", properties: ["hs_timestamp", "hubspot_owner_id", "hs_email_direction", "hs_email_status"] },
  // Meetings carry two dates that mean different things: hs_timestamp is when
  // the meeting is SCHEDULED (often months out) and hs_createdate is when it
  // was BOOKED. The board measures booking activity, so the row is stamped with
  // the latter and the scheduled time is kept alongside it.
  { type: "meeting", object: "meetings", properties: ["hs_timestamp", "hubspot_owner_id", "hs_meeting_outcome", "hs_createdate", "hs_meeting_title"] },
] as const;

/**
 * HubSpot stores a call's outcome as an opaque GUID. The labels come from
 * /calling/v1/dispositions; this is the account's current set, fetched once per
 * sync so a renamed or added disposition is picked up automatically.
 */
async function loadCallOutcomes(token: string): Promise<Map<string, string>> {
  try {
    const rows = await hubspotGet<{ id: string; label: string }[]>("/calling/v1/dispositions", token);
    return new Map(rows.map((r) => [r.id, r.label]));
  } catch {
    // Outcome labels are a nicety — never fail the whole activity sync for them.
    return new Map();
  }
}

/**
 * The client each meeting is for, resolved in batches of 100.
 *
 * First the associated company's name. Company associations are patchy in this
 * account (calendar-synced meetings often land with only a contact and a deal),
 * so a meeting with no company falls back to its associated deal's "Company
 * name" — the field the team actually fills in — then the deal name. Each hop is
 * batched, so a year of meetings costs a handful of calls, not one per meeting.
 */
async function loadMeetingCompanies(
  meetingIds: string[],
  token: string
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (meetingIds.length === 0) return out;
  try {
    const companyIdByMeeting = new Map<string, string>();
    for (let i = 0; i < meetingIds.length; i += 100) {
      const batch = meetingIds.slice(i, i + 100);
      const res = await hubspotPost<{ results?: { from: { id: string }; to?: { toObjectId: string }[] }[] }>(
        "/crm/v4/associations/meetings/companies/batch/read",
        { inputs: batch.map((id) => ({ id })) },
        token
      );
      for (const r of res.results ?? []) {
        const first = r.to?.[0]?.toObjectId;
        if (first) companyIdByMeeting.set(r.from.id, String(first));
      }
    }

    const companyIds = [...new Set(companyIdByMeeting.values())];
    const nameById = new Map<string, string>();
    for (let i = 0; i < companyIds.length; i += 100) {
      const batch = companyIds.slice(i, i + 100);
      const res = await hubspotPost<{ results?: { id: string; properties: Record<string, string> }[] }>(
        "/crm/v3/objects/companies/batch/read",
        { inputs: batch.map((id) => ({ id })), properties: ["name"] },
        token
      );
      for (const r of res.results ?? []) {
        if (r.properties?.name) nameById.set(r.id, r.properties.name);
      }
    }

    for (const [meetingId, companyId] of companyIdByMeeting) {
      const name = nameById.get(companyId);
      if (name) out.set(meetingId, name);
    }

    const unresolved = meetingIds.filter((id) => !out.has(id));
    const dealIdByMeeting = new Map<string, string>();
    for (let i = 0; i < unresolved.length; i += 100) {
      const batch = unresolved.slice(i, i + 100);
      const res = await hubspotPost<{ results?: { from: { id: string }; to?: { toObjectId: string }[] }[] }>(
        "/crm/v4/associations/meetings/deals/batch/read",
        { inputs: batch.map((id) => ({ id })) },
        token
      );
      for (const r of res.results ?? []) {
        const first = r.to?.[0]?.toObjectId;
        if (first) dealIdByMeeting.set(r.from.id, String(first));
      }
    }

    const dealIds = [...new Set(dealIdByMeeting.values())];
    const dealClientById = new Map<string, string>();
    for (let i = 0; i < dealIds.length; i += 100) {
      const batch = dealIds.slice(i, i + 100);
      const res = await hubspotPost<{ results?: { id: string; properties: Record<string, string | null> }[] }>(
        "/crm/v3/objects/deals/batch/read",
        { inputs: batch.map((id) => ({ id })), properties: ["company_name", "dealname"] },
        token
      );
      for (const r of res.results ?? []) {
        const name = r.properties?.company_name?.trim() || r.properties?.dealname?.trim();
        if (name) dealClientById.set(r.id, name);
      }
    }

    for (const [meetingId, dealId] of dealIdByMeeting) {
      const name = dealClientById.get(dealId);
      if (name) out.set(meetingId, name);
    }
  } catch {
    // A missing client name is a worse chart, never a failed sync.
  }
  return out;
}

export async function syncHubspotActivity(): Promise<{ calls: number; emails: number; meetings: number }> {
  const token = process.env.HUBSPOT_ACCESS_TOKEN ?? "";
  if (!token) throw new Error("HUBSPOT_ACCESS_TOKEN not set");

  const [ownerNameById, outcomeLabels] = await Promise.all([
    loadOwnerNames(token),
    loadCallOutcomes(token),
  ]);
  const counts: Record<string, number> = { call: 0, email: 0, meeting: 0 };
  const now = new Date();
  const allRows: {
    id: string; type: string; ownerId: string | null; ownerName: string | null;
    timestamp: Date; direction: string | null; status: string | null;
    durationMs: number | null; fromNumber: string | null; source: string | null;
    outcome: string | null; clientName: string | null;
    domain: string | null; kickoff: boolean | null; lastSyncedAt: Date;
  }[] = [];

  for (const source of ACTIVITY_SOURCES) {
    const results: HubSpotResult[] = [];
    let after: string | undefined;
    do {
      const body: Record<string, unknown> = {
        filterGroups: [{ filters: [{ propertyName: "hubspot_owner_id", operator: "IN", values: TRACKED_ACTIVITY_OWNERS }] }],
        properties: source.properties,
        sorts: [{ propertyName: "hs_timestamp", direction: "DESCENDING" }],
        limit: 100,
      };
      if (after) body.after = after;
      const page = await hubspotPost<HubSpotPage>(`/crm/v3/objects/${source.object}/search`, body, token);
      results.push(...page.results);
      after = page.paging?.next?.after;
    } while (after);

    // Only meetings carry a client; calls and emails stay counts-only.
    const meetingCompanies =
      source.type === "meeting"
        ? await loadMeetingCompanies(results.map((r) => r.id), token)
        : new Map<string, string>();

    // The company domain, for the activity that shows a two-way conversation:
    // every meeting, every reply received, and calls that reached someone or
    // were logged by hand. Outbound email and unanswered dials are one-way —
    // every cold prospect has those — so they are left as counts only.
    const conversational = results.filter((r) => {
      const p = r.properties;
      if (source.type === "meeting") return true;
      if (source.type === "email") return p.hs_email_direction === "INCOMING_EMAIL";
      const label = p.hs_call_disposition ? outcomeLabels.get(p.hs_call_disposition) : null;
      return !p.hs_call_disposition || label === "Connected" || label === "Meeting booked";
    });
    // A meeting with no company record or deal is named from its contact's
    // "Company name" field, when someone filled it in.
    const contactCompanies = new Map<string, string>();
    const domains = await loadContactDomains(
      source.object,
      conversational.map((r) => r.id),
      token,
      source.type === "meeting" ? contactCompanies : undefined
    );

    const rows = results
      .map((r) => {
        const p = r.properties;
        // A meeting is dated by when it was booked, not when it happens — a
        // meeting set today for March belongs in today's column.
        const ts =
          source.type === "meeting"
            ? parseDate(p.hs_createdate) ?? parseDate(p.hs_timestamp)
            : parseDate(p.hs_timestamp);
        if (!ts) return null; // no timestamp -> can't sit in a week bucket
        const ownerId = p.hubspot_owner_id ?? null;
        const durationRaw = p.hs_call_duration ? Number(p.hs_call_duration) : NaN;
        return {
          id: r.id,
          type: source.type as string,
          ownerId,
          ownerName: ownerId ? ownerNameById.get(ownerId) ?? null : null,
          timestamp: ts,
          direction: p.hs_call_direction ?? p.hs_email_direction ?? null,
          // For a meeting, status carries the scheduled date so the board can
          // distinguish "booked in October" from "happening in October".
          status:
            source.type === "meeting"
              ? p.hs_timestamp ?? null
              : p.hs_call_status ?? p.hs_email_status ?? null,
          durationMs: Number.isFinite(durationRaw) ? durationRaw : null,
          fromNumber: p.hs_call_from_number ?? null,
          source: p.hs_call_source ?? null,
          outcome: p.hs_call_disposition
            ? outcomeLabels.get(p.hs_call_disposition) ?? null
            : p.hs_meeting_outcome ?? null,
          clientName: meetingCompanies.get(r.id) ?? contactCompanies.get(r.id) ?? null,
          domain: domains.get(r.id) ?? null,
          // Read from the title, but only the yes/no is kept — never the title.
          kickoff: source.type === "meeting" ? isKickoffTitle(p.hs_meeting_title) : null,
          lastSyncedAt: now,
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);

    counts[source.type] = rows.length;
    allRows.push(...rows);
  }

  // Replace the tracked owners' activity wholesale — thousands of per-row upserts
  // are far too slow against the pooled DB, and a full replace also prunes
  // activities deleted in HubSpot for free. The length guard is load-bearing:
  // a transient empty fetch must never wipe the table.
  if (allRows.length > 0) {
    // ~8,500 rows take several seconds to write to the Seoul-hosted DB, past
    // Prisma's 5s default — the replace rolled back from a laptop in AU. The
    // whole replace still lands or nothing does.
    await db.$transaction(
      async (tx) => {
        await tx.hubspotActivity.deleteMany({ where: { ownerId: { in: TRACKED_ACTIVITY_OWNERS } } });
        await tx.hubspotActivity.createMany({ data: allRows, skipDuplicates: true });
      },
      { timeout: 60_000, maxWait: 10_000 }
    );
  }

  return { calls: counts.call ?? 0, emails: counts.email ?? 0, meetings: counts.meeting ?? 0 };
}

// ---------------------------------------------------------------------------
// Xero P&L Total Income
// ---------------------------------------------------------------------------

const SYNTH_CLIENT_NAME = "Xero P&L (Total Income)";
const PNL_CATEGORY = "xero_pnl_income";

interface XeroConfig { accessToken: string; refreshToken: string; tenantId: string; tenantName?: string; expiresAt?: number }

// Load the stored Xero token, refreshing + persisting it if expired.
export async function getValidXeroToken(): Promise<{ accessToken: string; tenantId: string }> {
  const cfgRow = await db.integrationConfig.findUnique({ where: { provider: "xero" } });
  if (!cfgRow || cfgRow.configJson === "{}") throw new Error("Xero not connected");
  let cfg = decryptJson<XeroConfig>(cfgRow.configJson);
  if (cfg.expiresAt && Date.now() > cfg.expiresAt - 60_000) {
    const r = await refreshToken(cfg.refreshToken);
    cfg = { ...cfg, accessToken: r.accessToken, refreshToken: r.refreshToken, expiresAt: Date.now() + r.expiresIn * 1000 };
    await db.integrationConfig.update({ where: { provider: "xero" }, data: { configJson: encryptJson(cfg as unknown as Record<string, unknown>) } });
  }
  return { accessToken: cfg.accessToken, tenantId: cfg.tenantId };
}

function parseXeroDate(value: string | undefined | null): Date | null {
  if (!value) return null;
  const epoch = value.match(/\/Date\((\d+)/);
  if (epoch) return new Date(parseInt(epoch[1], 10));
  const d = new Date(value);
  return isNaN(d.getTime()) ? null : d;
}

// Pull Xero repeating-invoice templates into XeroRepeatingInvoice (for the
// reconciliation against HubSpot retainers).
export async function syncXeroRepeatingInvoices(): Promise<{ count: number }> {
  const { accessToken, tenantId } = await getValidXeroToken();
  const repeating = await fetchRepeatingInvoices(accessToken, tenantId);
  for (const r of repeating) {
    const data = {
      id: r.RepeatingInvoiceID,
      xeroContactId: r.Contact?.ContactID ?? null,
      xeroContactName: r.Contact?.Name ?? null,
      status: r.Status ?? null,
      type: r.Type ?? null,
      scheduleUnit: r.Schedule?.Unit ?? null,
      scheduleInterval: r.Schedule?.Period ?? null,
      nextScheduledDate: parseXeroDate(r.Schedule?.NextScheduledDate ?? r.Schedule?.NextScheduledDateString),
      subTotal: r.SubTotal ?? null,
      totalTax: r.TotalTax ?? null,
      total: r.Total ?? null,
      currencyCode: r.CurrencyCode ?? null,
      reference: r.Reference ?? null,
      lineItemDescription: r.LineItems?.[0]?.Description ?? null,
      lastSyncedAt: new Date(),
    };
    await db.xeroRepeatingInvoice.upsert({ where: { id: r.RepeatingInvoiceID }, create: data, update: data });
  }
  return { count: repeating.length };
}

export async function syncXeroPnl(): Promise<{ months: number; removed: number; tenant?: string; costLines?: number; costRows?: number }> {
  const cfgRow = await db.integrationConfig.findUnique({ where: { provider: "xero" } });
  if (!cfgRow || cfgRow.configJson === "{}") throw new Error("Xero not connected");
  let cfg = decryptJson<XeroConfig>(cfgRow.configJson);

  if (cfg.expiresAt && Date.now() > cfg.expiresAt - 60_000) {
    const r = await refreshToken(cfg.refreshToken);
    cfg = { ...cfg, accessToken: r.accessToken, refreshToken: r.refreshToken, expiresAt: Date.now() + r.expiresIn * 1000 };
    await db.integrationConfig.update({ where: { provider: "xero" }, data: { configJson: encryptJson(cfg as unknown as Record<string, unknown>) } });
  }

  // 12 explicit month windows, not `timeframe=MONTH&periods=N`: Xero renders
  // those columns ending on the 30th, so every 31-day month silently loses its
  // last day (Aug 2026 read $623,866 instead of $674,459).
  const { income: pnl, costLines, summaries, incomeLines } = await fetchPnlByMonth(cfg.accessToken, cfg.tenantId, 12);

  let synth = await db.client.findFirst({ where: { name: SYNTH_CLIENT_NAME, source: "xero" } });
  if (!synth) synth = await db.client.create({ data: { name: SYNTH_CLIENT_NAME, source: "xero", status: "active" } });

  const removed = await db.financialRecord.deleteMany({
    where: { source: "xero", type: { in: ["retainer", "project"] }, NOT: { clientId: synth.id } },
  });

  for (const m of pnl) {
    await db.financialRecord.upsert({
      where: { clientId_month_type_category: { clientId: synth.id, month: m.month, type: "retainer", category: PNL_CATEGORY } },
      create: { clientId: synth.id, month: m.month, type: "retainer", category: PNL_CATEGORY, amount: m.totalIncome, source: "xero", description: "Xero P&L Total Income" },
      update: { amount: m.totalIncome },
    });
  }

  // Cost lines (Cost of Sales + Operating Expenses) per account/month — used to
  // build divisional margins from actual Xero costs. Stored as type="cost" on
  // the synthetic client; division mapping happens at read time.
  await db.financialRecord.deleteMany({ where: { clientId: synth.id, source: "xero", type: "cost" } });
  const costRows: { clientId: string; month: string; type: string; category: string; amount: number; source: string; description: string }[] = [];
  for (const line of costLines) {
    for (const [month, amount] of Object.entries(line.byMonth)) {
      if (!amount) continue;
      costRows.push({ clientId: synth.id, month, type: "cost", category: line.account, amount, source: "xero", description: line.section });
    }
  }
  if (costRows.length) await db.financialRecord.createMany({ data: costRows });

  // Per-account income lines — used to split revenue by division. Replaced
  // wholesale for the months we just fetched so a renamed or removed account
  // can't linger. Guarded: an empty fetch must never clear the table.
  if (incomeLines.length > 0) {
    const months = [...new Set(incomeLines.map((l) => l.month))];
    await db.$transaction([
      db.xeroPnlIncomeLine.deleteMany({ where: { month: { in: months } } }),
      db.xeroPnlIncomeLine.createMany({
        data: incomeLines.map((l) => ({ month: l.month, account: l.account, amount: l.amount })),
        skipDuplicates: true,
      }),
    ]);
  }

  // Quarterly splits for the revenue-allocation chart — eight quarters, so two
  // years of review sit side by side. Only complete quarters: the in-progress
  // one hasn't had its costs booked and would show an inflated profit share.
  for (const q of recentCompleteQuarters(8)) {
    const { period, label, ...rest } = await fetchPeriodPnl(
      cfg.accessToken, cfg.tenantId, q.period, q.label, q.fromDate, q.toDate
    );
    await db.xeroPeriodPnl.upsert({
      where: { period },
      create: { period, label, ...rest, lastSyncedAt: new Date() },
      update: { label, ...rest, lastSyncedAt: new Date() },
    });
  }

  // Monthly P&L summary — powers the Expenses and Net Profit charts. Stored in
  // its own table rather than as FinancialRecords so summing type="cost" rows
  // elsewhere can never double-count these totals.
  for (const m of summaries) {
    const data = {
      totalIncome: m.totalIncome,
      otherIncome: m.otherIncome,
      costOfSales: m.costOfSales,
      operatingExpenses: m.operatingExpenses,
      grossProfit: m.grossProfit,
      netProfit: m.netProfit,
      lastSyncedAt: new Date(),
    };
    await db.xeroPnlMonth.upsert({ where: { month: m.month }, create: { month: m.month, ...data }, update: data });
  }

  return { months: pnl.length, removed: removed.count, tenant: cfg.tenantName, costLines: costLines.length, costRows: costRows.length };
}
