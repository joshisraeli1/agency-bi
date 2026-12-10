import { db } from "@/lib/db";
import { fetchSalesDocumentsForMonth, type XeroInvoice } from "@/lib/integrations/xero";
import { getValidXeroToken } from "@/lib/sync/refresh-syncs";
import { getReconciliationAliases } from "@/lib/reconciliation/aliases";
import { DIVISION_KEYS } from "@/lib/divisions";
import { getDivisionDashboard } from "./division-dashboard";

/**
 * Which clients make up the gap between what HubSpot has under contract and
 * what Xero invoiced, for one month.
 *
 * The P&L page can only say "HubSpot is $8,500 ahead" because the P&L is
 * per account, not per client. This goes one level down: the month's actual
 * sales invoices and credit notes, matched client by client to the HubSpot book.
 */

/**
 * Xero revenue account codes, by division. The Xero connection is not granted
 * the chart-of-accounts scope, so codes cannot be resolved to names at run
 * time; these were confirmed by tying each code's November 2026 invoice total
 * to its P&L account. A code missing here is reported, never guessed.
 */
const ACCOUNT_DIVISION: Record<string, string> = {
  "262": "Ads Management",
  "264": "Social Media Management",
  "266": "Content Delivery",
};
/** Creator revenue is billed in Xero but never held in HubSpot. Left out on
 *  both sides, as the division reconciliation already does. */
const CREATOR_CODES = new Set(["272", "273"]);

/** Differences smaller than this are rounding, part-months or GST slips. */
const MATERIAL = 500;

export type GapKind =
  | "not_invoiced" // in HubSpot, nothing invoiced to that client this month
  | "under_invoiced"
  | "over_invoiced"
  | "credited" // a credit note outweighed the month's invoices
  | "not_in_hubspot" // invoiced, no HubSpot client found
  | "likely_alias"; // unmatched on both sides at the same amount

export interface GapItem {
  kind: GapKind;
  client: string;
  xeroName: string | null;
  hubspot: number;
  xero: number;
  /** Xero minus HubSpot for this division. Negative = HubSpot ahead. */
  delta: number;
  note: string;
}

export interface DivisionGap {
  division: string;
  hubspot: number;
  xero: number;
  items: GapItem[];
}

export interface InvoiceGap {
  month: string;
  divisions: DivisionGap[];
  /** Invoiced to a revenue account this report does not know. */
  unmappedCodes: { code: string; amount: number }[];
}

const norm = (n: string | null | undefined) =>
  (n ?? "")
    .toLowerCase()
    .replace(/\b(pty|ltd|inc|llc|co|limited|the|australia|aust|au)\b/g, "")
    .replace(/[^a-z0-9]/g, "");

const fmt = (n: number) => `$${Math.round(Math.abs(n)).toLocaleString()}`;

interface HsEntry {
  node: string;
  key: string; // client id, or deal id when the deal has no client
  division: string;
  name: string;
  amount: number;
}

interface XeroContact {
  node: string;
  id: string;
  name: string;
  /** Contact name, references and line descriptions, normalised — invoices
   *  billed to a legal entity usually name the brand in the description. */
  text: string;
  byDivision: Map<string, number>;
}

/** Ex-GST AUD value of one line. */
function lineExGst(doc: XeroInvoice, line: XeroInvoice["LineItems"][number]): number {
  const gross = line.LineAmount ?? 0;
  const ex = doc.LineAmountTypes === "Inclusive" ? gross - (line.TaxAmount ?? 0) : gross;
  return doc.CurrencyRate && doc.CurrencyRate > 0 ? ex / doc.CurrencyRate : ex;
}

export async function getInvoiceGap(month: string): Promise<InvoiceGap> {
  const { accessToken, tenantId } = await getValidXeroToken();
  const [docs, aliases, clients, recon, dashboards] = await Promise.all([
    fetchSalesDocumentsForMonth(accessToken, tenantId, month),
    getReconciliationAliases(),
    db.client.findMany({ select: { id: true, name: true, xeroContactId: true } }),
    db.reconciliation.findMany({
      where: { xeroRepeatingInvoiceId: { not: null } },
      select: {
        hubspotDealId: true,
        hubspotDeal: { select: { clientId: true } },
        xeroRepeatingInvoice: { select: { xeroContactId: true } },
      },
    }),
    Promise.all(DIVISION_KEYS.map((d) => getDivisionDashboard(d, 24))),
  ]);

  // ---- Xero side: what each contact was invoiced, per division -------------
  const contacts = new Map<string, XeroContact>();
  const unmapped = new Map<string, number>();
  const add = (doc: XeroInvoice, sign: 1 | -1) => {
    if (!["AUTHORISED", "PAID"].includes(doc.Status)) return;
    for (const line of doc.LineItems ?? []) {
      const code = line.AccountCode ?? "";
      if (CREATOR_CODES.has(code)) continue;
      const amt = sign * lineExGst(doc, line);
      const division = ACCOUNT_DIVISION[code];
      if (!division) {
        unmapped.set(code || "(none)", (unmapped.get(code || "(none)") ?? 0) + amt);
        continue;
      }
      const id = doc.Contact.ContactID;
      const c = contacts.get(id) ?? {
        node: `x:${id}`,
        id,
        name: doc.Contact.Name,
        text: "",
        byDivision: new Map<string, number>(),
      };
      c.text += ` ${norm(doc.Contact.Name)} ${norm(doc.Reference)} ${norm(line.Description)}`;
      c.byDivision.set(division, (c.byDivision.get(division) ?? 0) + amt);
      contacts.set(id, c);
    }
  };
  for (const inv of docs.invoices) add(inv, 1);
  for (const cn of docs.creditNotes) add(cn, -1);

  // ---- HubSpot side: the same month as the division pages show it ----------
  const hs: HsEntry[] = [];
  DIVISION_KEYS.forEach((division, i) => {
    const row = dashboards[i].months.find((m) => m.month === month);
    if (!row) return;
    const merged = new Map<string, HsEntry>();
    // Project work is in the comparison on purpose: Xero invoices it, so
    // leaving it out would make every project read as "not in HubSpot".
    for (const c of [...row.liveClients, ...row.projects]) {
      const e = merged.get(c.id);
      if (e) e.amount += c.revenue;
      else merged.set(c.id, { node: `h:${c.id}`, key: c.id, division, name: c.name.trim(), amount: c.revenue });
    }
    hs.push(...merged.values());
  });

  // ---- Match --------------------------------------------------------------
  const clientById = new Map(clients.map((c) => [c.id, c]));
  const contactsByKey = new Map<string, Set<string>>();
  for (const r of recon) {
    const cid = r.xeroRepeatingInvoice?.xeroContactId;
    if (!cid) continue;
    for (const k of [r.hubspotDealId, r.hubspotDeal.clientId]) {
      if (!k) continue;
      const set = contactsByKey.get(k) ?? new Set<string>();
      set.add(cid);
      contactsByKey.set(k, set);
    }
  }

  const parent = new Map<string, string>();
  const find = (n: string): string => {
    while (parent.get(n) !== n) {
      const p = parent.get(n)!;
      parent.set(n, parent.get(p)!);
      n = p;
    }
    return n;
  };
  const union = (a: string, b: string) => parent.set(find(a), find(b));
  for (const e of hs) parent.set(e.node, e.node);
  for (const c of contacts.values()) parent.set(c.node, c.node);

  // One client in two divisions is one client.
  const nodeByKey = new Map<string, string>();
  for (const e of hs) {
    const prev = nodeByKey.get(e.key);
    if (prev) union(prev, e.node);
    else nodeByKey.set(e.key, e.node);
  }

  const contactList = [...contacts.values()];
  for (const e of hs) {
    const client = clientById.get(e.key);
    const names = [e.name, client?.name];
    for (const a of aliases) {
      if (names.some((n) => n && norm(a.clientName) === norm(n))) names.push(a.xeroName);
    }
    const keys = [...new Set(names.map(norm).filter((n) => n.length >= 3))];
    const linked = contactsByKey.get(e.key);
    for (const c of contactList) {
      const cn = norm(c.name);
      const hit =
        (client?.xeroContactId && client.xeroContactId === c.id) ||
        linked?.has(c.id) ||
        keys.some(
          (k) =>
            k === cn ||
            (k.length >= 5 && cn.length >= 5 && (k.includes(cn) || cn.includes(k))) ||
            (k.length >= 4 && c.text.includes(k))
        );
      if (hit) union(e.node, c.node);
    }
  }

  // ---- Components ------------------------------------------------------------
  interface Group {
    hs: HsEntry[];
    xero: XeroContact[];
  }
  const groups = new Map<string, Group>();
  const groupOf = (node: string) => {
    const root = find(node);
    const g = groups.get(root) ?? { hs: [], xero: [] };
    groups.set(root, g);
    return g;
  };
  for (const e of hs) groupOf(e.node).hs.push(e);
  for (const c of contactList) groupOf(c.node).xero.push(c);

  // Unmatched on both sides at the same amount is almost always one client
  // under two names (Pilot is invoiced as "Hims Australia"). Pair them, but
  // say so rather than silently treating them as matched.
  const total = (g: Group) => g.xero.reduce((s, c) => s + [...c.byDivision.values()].reduce((a, b) => a + b, 0), 0);
  const hsOnly = [...groups.values()].filter((g) => g.xero.length === 0);
  const xeroOnly = [...groups.values()].filter((g) => g.hs.length === 0 && total(g) > 0);
  const aliasPairs = new Map<Group, Group>();
  const takenX = new Set<Group>();
  for (const h of hsOnly.sort((a, b) => b.hs[0].amount - a.hs[0].amount)) {
    const amt = h.hs.reduce((s, e) => s + e.amount, 0);
    const match = xeroOnly.find((x) => !takenX.has(x) && Math.abs(total(x) - amt) < 1);
    if (match) {
      takenX.add(match);
      aliasPairs.set(h, match);
    }
  }

  // ---- Findings, per division -----------------------------------------------
  const items = new Map<string, GapItem[]>(DIVISION_KEYS.map((d) => [d, []]));
  const clientLabel = (g: Group) => [...new Set(g.hs.map((e) => e.name))].join(" + ");
  const xeroLabel = (g: Group) => (g.xero.length ? g.xero.map((c) => c.name).join(" + ") : null);

  for (const g of groups.values()) {
    if (takenX.has(g)) continue; // reported with its HubSpot half
    const paired = aliasPairs.get(g);
    if (paired) {
      const e = g.hs[0];
      const xAmt = total(paired);
      items.get(e.division)!.push({
        kind: "likely_alias",
        client: clientLabel(g),
        xeroName: xeroLabel(paired),
        hubspot: e.amount,
        xero: Math.round(xAmt),
        delta: 0,
        note: `Probably invoiced as "${xeroLabel(paired)}" — same ${fmt(xAmt)}. Add an alias so it matches automatically.`,
      });
      continue;
    }

    const divisions = new Set([...g.hs.map((e) => e.division), ...g.xero.flatMap((c) => [...c.byDivision.keys()])]);
    const hsBy = (d: string) => g.hs.filter((e) => e.division === d).reduce((s, e) => s + e.amount, 0);
    const xBy = (d: string) => g.xero.reduce((s, c) => s + (c.byDivision.get(d) ?? 0), 0);

    for (const d of divisions) {
      if (!items.has(d)) continue;
      const h = hsBy(d);
      const x = Math.round(xBy(d));
      const delta = x - h;
      if (Math.abs(delta) < MATERIAL) continue;
      // The same client in another division, when its numbers there are off
      // too — usually work invoiced to the wrong revenue account.
      const elsewhere = [...divisions]
        .filter((o) => o !== d && Math.abs(xBy(o) - hsBy(o)) >= MATERIAL)
        .map((o) => ` Under ${o} it was invoiced ${fmt(xBy(o))}${xBy(o) < 0 ? " in credit" : ""} against ${fmt(hsBy(o))} in HubSpot, so some of this may sit in the wrong account.`)
        .join("");
      let kind: GapKind;
      let note: string;
      if (x < 0) {
        kind = "credited";
        note = `A ${fmt(x)} credit note was posted${h > 0 ? ` against ${fmt(h)} in HubSpot` : ""} — a refund or a correction.`;
      } else if (g.hs.length === 0 || h === 0) {
        kind = "not_in_hubspot";
        note = g.hs.length
          ? `Invoiced ${fmt(x)} here, but HubSpot holds nothing for this client in ${d}.`
          : `Invoiced ${fmt(x)}, no HubSpot client found. A deal missing from HubSpot, or a Xero name that needs an alias.`;
      } else if (x === 0) {
        kind = "not_invoiced";
        note = `Nothing invoiced this month against ${fmt(h)} in HubSpot.`;
      } else if (delta < 0) {
        kind = "under_invoiced";
        note = `Invoiced ${fmt(x)} against ${fmt(h)} in HubSpot — ${fmt(delta)} short.`;
      } else {
        kind = "over_invoiced";
        note = `Invoiced ${fmt(x)} against ${fmt(h)} in HubSpot — ${fmt(delta)} more.`;
      }
      note += elsewhere;
      items.get(d)!.push({
        kind,
        client: g.hs.length ? clientLabel(g) : (xeroLabel(g) ?? "Unknown"),
        xeroName: xeroLabel(g),
        hubspot: h,
        xero: x,
        delta,
        note,
      });
    }
  }

  return {
    month,
    divisions: DIVISION_KEYS.map((division) => {
      const list = items.get(division)!;
      return {
        division,
        hubspot: hs.filter((e) => e.division === division).reduce((s, e) => s + e.amount, 0),
        xero: Math.round(contactList.reduce((s, c) => s + (c.byDivision.get(division) ?? 0), 0)),
        // Biggest money first; alias suggestions last, they move nothing.
        items: list.sort((a, b) => Number(a.kind === "likely_alias") - Number(b.kind === "likely_alias") || Math.abs(b.delta) - Math.abs(a.delta)),
      };
    }),
    unmappedCodes: [...unmapped]
      .map(([code, amount]) => ({ code, amount: Math.round(amount) }))
      .filter((u) => Math.abs(u.amount) >= MATERIAL),
  };
}
