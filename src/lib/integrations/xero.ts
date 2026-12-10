import { xeroRateLimiter } from "@/lib/sync/rate-limiter";

const BASE_URL = "https://api.xero.com/api.xro/2.0";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface XeroInvoice {
  InvoiceID: string;
  InvoiceNumber: string;
  Type: string; // ACCREC | ACCPAY
  Contact: {
    ContactID: string;
    Name: string;
  };
  Status: string;
  DateString: string;
  DueDateString: string;
  SubTotal: number;
  TotalTax: number;
  Total: number;
  AmountDue: number;
  AmountPaid: number;
  CurrencyCode: string;
  /** Units of the invoice currency per unit of the base currency (AUD). */
  CurrencyRate?: number;
  Reference?: string;
  LineAmountTypes?: string; // Exclusive | Inclusive | NoTax
  LineItems: XeroLineItem[];
}

export interface XeroLineItem {
  Description: string;
  Quantity: number;
  UnitAmount: number;
  LineAmount: number;
  TaxAmount?: number;
  AccountCode: string;
}

export interface XeroExpense {
  BankTransactionID: string;
  Type: string; // SPEND | RECEIVE
  Contact: {
    ContactID: string;
    Name: string;
  };
  DateString: string;
  SubTotal: number;
  TotalTax: number;
  Total: number;
  Status: string;
  LineItems: XeroLineItem[];
}

export interface XeroContact {
  ContactID: string;
  Name: string;
  FirstName?: string;
  LastName?: string;
  EmailAddress?: string;
  ContactStatus: string;
  IsCustomer: boolean;
  IsSupplier: boolean;
}

interface XeroOrganisation {
  Name: string;
  ShortCode: string;
}

interface XeroTokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  token_type: string;
  scope: string;
}

interface XeroConnectionResponse {
  id: string;
  tenantId: string;
  tenantType: string;
  tenantName: string;
}

// ---------------------------------------------------------------------------
// Private fetch helper
// ---------------------------------------------------------------------------

async function xeroFetch<T>(
  accessToken: string,
  tenantId: string,
  path: string,
  params?: Record<string, string>
): Promise<T> {
  await xeroRateLimiter.acquire();

  const url = new URL(`${BASE_URL}${path}`);
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value);
    }
  }

  const response = await fetch(url.toString(), {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "xero-tenant-id": tenantId,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
  });

  if (!response.ok) {
    const errorBody = await response.text();
    let message = `Xero API error: ${response.status}`;
    try {
      const parsed = JSON.parse(errorBody);
      message = parsed.Message || parsed.Detail || message;
    } catch {
      // Use default message
    }
    throw new Error(message);
  }

  return response.json() as Promise<T>;
}

// ---------------------------------------------------------------------------
// Profit & Loss report (actual revenue, accrual basis)
// ---------------------------------------------------------------------------

export interface PnlMonth {
  month: string; // YYYY-MM
  totalIncome: number; // ex-GST (P&L is always ex-GST)
}

const MONTH_NAMES: Record<string, string> = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
  jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
};

/** Parse a Xero P&L period header like "31 May 26" -> "2026-05". */
function parseXeroPeriodLabel(label: string): string | null {
  const m = label.trim().match(/(\d{1,2})\s+([A-Za-z]{3})\s+(\d{2,4})/);
  if (!m) return null;
  const mon = MONTH_NAMES[m[2].toLowerCase()];
  if (!mon) return null;
  const yr = m[3].length === 2 ? `20${m[3]}` : m[3];
  return `${yr}-${mon}`;
}

export interface PeriodPnlSplit {
  period: string; // "2026-Q1" — sortable key
  label: string; // "Q1 FY27"
  fromDate: string;
  toDate: string;
  income: number;
  directLabour: number;
  costOfSalesOther: number;
  operatingExpenses: number;
  operatingProfit: number;
}

/** Wages, salaries and super are labour; everything else in cost of sales isn't. */
const isLabourAccount = (account: string): boolean => {
  const a = account.toLowerCase();
  return a.includes("wages") || a.includes("salaries") || a.includes("superannuation");
};

/**
 * Profit & Loss for an arbitrary date window, split into the four buckets of the
 * revenue-allocation chart. Direct labour is pulled out of cost of sales;
 * overhead salaries stay inside operating expenses, which is what makes
 * "Direct Labour" mean delivery labour rather than all payroll.
 */
export async function fetchPeriodPnl(
  accessToken: string,
  tenantId: string,
  period: string,
  label: string,
  fromDate: string,
  toDate: string
): Promise<PeriodPnlSplit> {
  const report = await xeroFetch<{ Reports?: { Rows?: XeroReportRow[] }[] }>(
    accessToken,
    tenantId,
    "/Reports/ProfitAndLoss",
    { fromDate, toDate, standardLayout: "true" }
  );
  const rows = report.Reports?.[0]?.Rows ?? [];
  const num = (v: string | undefined) => parseFloat(v ?? "0") || 0;

  let income = 0;
  let directLabour = 0;
  let costOfSalesOther = 0;
  let operatingExpenses = 0;

  for (const sec of rows) {
    if (sec.RowType !== "Section") continue;

    if (sec.Title === "Income") {
      const t = (sec.Rows ?? []).find((r) => r.Cells?.[0]?.Value === "Total Income");
      income = num(t?.Cells?.[1]?.Value);
      continue;
    }
    const title = (sec.Title ?? "").toLowerCase();
    if (title.includes("cost of sales")) {
      for (const row of sec.Rows ?? []) {
        if (row.RowType !== "Row") continue;
        const account = row.Cells?.[0]?.Value ?? "";
        const amount = num(row.Cells?.[1]?.Value);
        if (isLabourAccount(account)) directLabour += amount;
        else costOfSalesOther += amount;
      }
      continue;
    }
    if (title.includes("operating expense")) {
      const t = (sec.Rows ?? []).find((r) => r.Cells?.[0]?.Value === "Total Operating Expenses");
      operatingExpenses = num(t?.Cells?.[1]?.Value);
    }
  }

  // Derived from the parts rather than Xero's Net Profit row: that row also
  // includes Other Income (interest), so the four segments would sum to more
  // than 100% of revenue and the stacked chart would overshoot.
  const operatingProfit = income - directLabour - costOfSalesOther - operatingExpenses;

  return { period, label, fromDate, toDate, income, directLabour, costOfSalesOther, operatingExpenses, operatingProfit };
}

/**
 * The `count` most recent COMPLETE Australian FY quarters (Jul-Sep = Q1), newest
 * last. The in-progress quarter is excluded — its costs aren't booked yet, so it
 * would show an inflated profit share.
 */
export function recentCompleteQuarters(
  count: number,
  now = new Date()
): { period: string; label: string; fromDate: string; toDate: string }[] {
  // Index the current quarter, then step back one so we start from a complete one.
  const qIndex = Math.floor(now.getMonth() / 3); // calendar quarter 0-3
  let year = now.getFullYear();
  let q = qIndex - 1;
  if (q < 0) {
    q = 3;
    year -= 1;
  }

  const out: { period: string; label: string; fromDate: string; toDate: string }[] = [];
  for (let i = 0; i < count; i++) {
    const startMonth = q * 3; // 0, 3, 6, 9
    const from = new Date(year, startMonth, 1);
    const to = new Date(year, startMonth + 3, 0); // last day of the quarter
    const iso = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    // Australian FY quarter: Jul-Sep is Q1 of the FY ending the following June.
    const fyQuarter = ((startMonth - 6 + 12) % 12) / 3 + 1;
    const fyEndYear = startMonth >= 6 ? year + 1 : year;
    out.push({
      period: `${iso(from).slice(0, 7)}`,
      label: `Q${fyQuarter} FY${String(fyEndYear).slice(2)}`,
      fromDate: iso(from),
      toDate: iso(to),
    });
    q -= 1;
    if (q < 0) {
      q = 3;
      year -= 1;
    }
  }
  return out.reverse();
}

/** The `YYYY-MM` keys for the `count` months ending with the month containing `now`. */
function recentMonthKeys(count: number, now = new Date()): string[] {
  const out: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}

/** Inclusive first/last day of a `YYYY-MM` month, as Xero date strings. */
function monthWindow(month: string): { fromDate: string; toDate: string } {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(y, m, 0).getDate();
  return { fromDate: `${month}-01`, toDate: `${month}-${String(last).padStart(2, "0")}` };
}

export interface PnlIncomeLine {
  month: string; // YYYY-MM
  account: string;
  amount: number; // ex-GST
}

export interface PnlSummary {
  month: string; // YYYY-MM
  totalIncome: number;
  otherIncome: number;
  costOfSales: number;
  operatingExpenses: number;
  grossProfit: number;
  /** Xero's own Net Profit row — authoritative, not recomputed from the parts. */
  netProfit: number;
}

interface MonthPnl extends PnlSummary {
  costs: { account: string; section: "cogs" | "opex"; amount: number }[];
  /** Per-account income lines — needed to split revenue by division. */
  income: { account: string; amount: number }[];
}

const costSectionKind = (title: string | undefined): "cogs" | "opex" | null => {
  const t = (title ?? "").toLowerCase();
  if (t.includes("cost of sales")) return "cogs";
  if (t.includes("operating expense")) return "opex";
  return null;
};

/**
 * Fetch one month of P&L using an explicit date window.
 *
 * We must NOT use `timeframe=MONTH&periods=N` here. Xero renders those columns
 * ending on the 30th of each month, so every 31-day month silently loses its
 * last day — August 2026 came back as $623,866 instead of $674,459, and the
 * eleven months to Aug 2026 were understated by $250,940 in total. An explicit
 * fromDate/toDate spanning the real month is exact. It costs one request per
 * month, which is why income and cost lines are parsed from the same response.
 */
async function fetchMonthPnl(accessToken: string, tenantId: string, month: string): Promise<MonthPnl> {
  const { fromDate, toDate } = monthWindow(month);
  const report = await xeroFetch<{ Reports?: { Rows?: XeroReportRow[] }[] }>(
    accessToken,
    tenantId,
    "/Reports/ProfitAndLoss",
    { fromDate, toDate, standardLayout: "true" }
  );
  const rows = report.Reports?.[0]?.Rows ?? [];

  const num = (v: string | undefined) => parseFloat(v ?? "0") || 0;
  const summaryValue = (sec: XeroReportRow, label: string): number | null => {
    const row = (sec.Rows ?? []).find((r) => r.Cells?.[0]?.Value === label);
    return row ? num(row.Cells?.[1]?.Value) : null;
  };

  let totalIncome = 0;
  let otherIncome = 0;
  let costOfSales = 0;
  let operatingExpenses = 0;
  let grossProfit = 0;
  let netProfit = 0;
  const costs: MonthPnl["costs"] = [];
  const income: MonthPnl["income"] = [];

  for (const sec of rows) {
    if (sec.RowType !== "Section") continue;

    // Gross Profit and Net Profit live in untitled sections as plain Rows.
    const gp = summaryValue(sec, "Gross Profit");
    if (gp !== null) grossProfit = gp;
    const np = summaryValue(sec, "Net Profit");
    if (np !== null) netProfit = np;

    if (sec.Title === "Income") {
      totalIncome = summaryValue(sec, "Total Income") ?? 0;
      for (const row of sec.Rows ?? []) {
        if (row.RowType !== "Row") continue; // skip the "Total Income" SummaryRow
        const account = row.Cells?.[0]?.Value ?? "";
        if (account) income.push({ account, amount: num(row.Cells?.[1]?.Value) });
      }
      continue;
    }
    if (sec.Title === "Plus Other Income") {
      otherIncome = summaryValue(sec, "Total Other Income") ?? 0;
      continue;
    }

    const kind = costSectionKind(sec.Title);
    if (!kind) continue;
    if (kind === "cogs") costOfSales = summaryValue(sec, "Total Cost of Sales") ?? 0;
    if (kind === "opex") operatingExpenses = summaryValue(sec, "Total Operating Expenses") ?? 0;

    for (const row of sec.Rows ?? []) {
      if (row.RowType !== "Row") continue; // skip the section's "Total ..." SummaryRow
      const account = row.Cells?.[0]?.Value ?? "";
      if (!account) continue;
      costs.push({ account, section: kind, amount: num(row.Cells?.[1]?.Value) });
    }
  }

  return { month, totalIncome, otherIncome, costOfSales, operatingExpenses, grossProfit, netProfit, costs, income };
}

/**
 * Fetch income and cost lines for the most recent `months` calendar months,
 * one request per month so each window covers the full month. Sequential on
 * purpose — Xero's report endpoints are rate-limited.
 */
export async function fetchPnlByMonth(
  accessToken: string,
  tenantId: string,
  months = 12
): Promise<{ income: PnlMonth[]; costLines: PnlCostLine[]; summaries: PnlSummary[]; incomeLines: PnlIncomeLine[] }> {
  const keys = recentMonthKeys(months);
  const results: MonthPnl[] = [];
  for (const key of keys) {
    results.push(await fetchMonthPnl(accessToken, tenantId, key));
  }

  const income: PnlMonth[] = results.map((r) => ({ month: r.month, totalIncome: r.totalIncome }));

  // Re-shape per-month costs into one entry per account, keyed by month.
  const byAccount = new Map<string, PnlCostLine>();
  for (const r of results) {
    for (const c of r.costs) {
      const key = `${c.section}:${c.account}`;
      const line = byAccount.get(key) ?? { account: c.account, section: c.section, byMonth: {} };
      line.byMonth[r.month] = c.amount;
      byAccount.set(key, line);
    }
  }

  const summaries: PnlSummary[] = results.map(({ costs: _costs, income: _income, ...rest }) => rest);

  const incomeLines: PnlIncomeLine[] = [];
  for (const r of results) {
    for (const line of r.income) {
      incomeLines.push({ month: r.month, account: line.account, amount: line.amount });
    }
  }

  return { income, costLines: [...byAccount.values()], summaries, incomeLines };
}

/**
 * Fetch monthly Total Income from Xero's Profit & Loss report (accrual basis,
 * standard layout). Returns one entry per period column. Total Income is the
 * actual revenue line and is reported ex-GST.
 */
export async function fetchProfitAndLoss(
  accessToken: string,
  tenantId: string,
  periods = 11
): Promise<PnlMonth[]> {
  // Xero limits `periods` to 1–11 (so up to 12 monthly columns per request).
  const safePeriods = Math.max(1, Math.min(periods, 11));
  const report = await xeroFetch<{ Reports?: { Rows?: XeroReportRow[] }[] }>(
    accessToken,
    tenantId,
    "/Reports/ProfitAndLoss",
    { timeframe: "MONTH", periods: String(safePeriods), standardLayout: "true" }
  );
  const rep = report.Reports?.[0];
  const rows = rep?.Rows ?? [];

  const header = rows.find((r) => r.RowType === "Header");
  const labels = (header?.Cells ?? []).map((c) => c.Value ?? "");

  let totalCells: string[] = [];
  for (const sec of rows) {
    if (sec.RowType !== "Section" || sec.Title !== "Income") continue;
    const totalRow = (sec.Rows ?? []).find(
      (r) => r.RowType === "SummaryRow" && r.Cells?.[0]?.Value === "Total Income"
    );
    if (totalRow) totalCells = (totalRow.Cells ?? []).map((c) => c.Value ?? "");
  }

  const out: PnlMonth[] = [];
  for (let i = 1; i < labels.length; i++) {
    const month = parseXeroPeriodLabel(labels[i]);
    if (!month) continue;
    out.push({ month, totalIncome: parseFloat(totalCells[i] ?? "0") || 0 });
  }
  return out;
}

export interface PnlCostLine {
  account: string;
  section: "cogs" | "opex";
  byMonth: Record<string, number>; // YYYY-MM -> amount (ex-GST)
}

/**
 * Fetch the individual expense lines from the P&L — "Less Cost of Sales" and
 * "Less Operating Expenses" — per account, per month. Used to build divisional
 * team/cost margins from actual Xero data.
 */
export async function fetchPnlCostLines(
  accessToken: string,
  tenantId: string,
  periods = 11
): Promise<PnlCostLine[]> {
  const safePeriods = Math.max(1, Math.min(periods, 11));
  const report = await xeroFetch<{ Reports?: { Rows?: XeroReportRow[] }[] }>(
    accessToken,
    tenantId,
    "/Reports/ProfitAndLoss",
    { timeframe: "MONTH", periods: String(safePeriods), standardLayout: "true" }
  );
  const rows = report.Reports?.[0]?.Rows ?? [];
  const header = rows.find((r) => r.RowType === "Header");
  const months = (header?.Cells ?? []).map((c) => parseXeroPeriodLabel(c.Value ?? ""));

  const sectionKind = (title: string | undefined): "cogs" | "opex" | null => {
    const t = (title ?? "").toLowerCase();
    if (t.includes("cost of sales")) return "cogs";
    if (t.includes("operating expense")) return "opex";
    return null;
  };

  const lines: PnlCostLine[] = [];
  for (const sec of rows) {
    if (sec.RowType !== "Section") continue;
    const kind = sectionKind(sec.Title);
    if (!kind) continue;
    for (const row of sec.Rows ?? []) {
      if (row.RowType !== "Row") continue; // skip SummaryRow (Total ...)
      const account = row.Cells?.[0]?.Value ?? "";
      if (!account) continue;
      const byMonth: Record<string, number> = {};
      for (let i = 1; i < (row.Cells?.length ?? 0); i++) {
        const month = months[i];
        if (!month) continue;
        byMonth[month] = parseFloat(row.Cells?.[i]?.Value ?? "0") || 0;
      }
      lines.push({ account, section: kind, byMonth });
    }
  }
  return lines;
}

interface XeroReportRow {
  RowType: string;
  Title?: string;
  Cells?: { Value?: string }[];
  Rows?: XeroReportRow[];
}

// ---------------------------------------------------------------------------
// OAuth2
// ---------------------------------------------------------------------------

export function getAuthUrl(): string {
  const clientId = process.env.XERO_CLIENT_ID;
  if (!clientId) throw new Error("XERO_CLIENT_ID not set");

  const redirectUri = `${process.env.NEXT_PUBLIC_APP_URL}/api/integrations/xero/callback`;
  // Granular scopes (required for apps created on/after 2 Mar 2026 — the broad
  // accounting.transactions/.read scopes are rejected with invalid_scope).
  // Maps to the endpoints this integration calls: /Invoices + /RepeatingInvoices
  // (invoices.read), /BankTransactions (banktransactions.read), /Contacts, and
  // the Profit & Loss report (reports.profitandloss.read) for actual revenue.
  const scopes =
    "openid profile email accounting.invoices.read accounting.banktransactions.read accounting.contacts.read accounting.reports.profitandloss.read offline_access";

  const url = new URL("https://login.xero.com/identity/connect/authorize");
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("scope", scopes);
  url.searchParams.set("state", "xero-oauth");

  // Xero's identity server does not decode "+" to a space in the scope param,
  // so URLSearchParams' default "+" encoding causes invalid_scope. Force %20.
  return `${url.origin}${url.pathname}?${url.searchParams.toString().replace(/\+/g, "%20")}`;
}

export async function exchangeCode(code: string): Promise<{
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  tenantId: string;
  tenantName: string;
}> {
  const clientId = process.env.XERO_CLIENT_ID;
  const clientSecret = process.env.XERO_CLIENT_SECRET;
  if (!clientId || !clientSecret) throw new Error("Xero OAuth credentials not set");

  const redirectUri = `${process.env.NEXT_PUBLIC_APP_URL}/api/integrations/xero/callback`;
  const basicAuth = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");

  const tokenRes = await fetch("https://identity.xero.com/connect/token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${basicAuth}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
    }),
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text();
    throw new Error(`Failed to exchange code: ${errText}`);
  }

  const tokens: XeroTokenResponse = await tokenRes.json();

  // Get tenant (connection) info
  const connectionsRes = await fetch("https://api.xero.com/connections", {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
  });

  if (!connectionsRes.ok) {
    throw new Error("Failed to fetch Xero connections");
  }

  const connections: XeroConnectionResponse[] = await connectionsRes.json();
  if (connections.length === 0) {
    throw new Error("No Xero organisations connected");
  }

  const connection = connections[0];

  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresIn: tokens.expires_in,
    tenantId: connection.tenantId,
    tenantName: connection.tenantName,
  };
}

export async function refreshToken(currentRefreshToken: string): Promise<{
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}> {
  const clientId = process.env.XERO_CLIENT_ID;
  const clientSecret = process.env.XERO_CLIENT_SECRET;
  if (!clientId || !clientSecret) throw new Error("Xero OAuth credentials not set");

  const basicAuth = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");

  const tokenRes = await fetch("https://identity.xero.com/connect/token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${basicAuth}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: currentRefreshToken,
    }),
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text();
    throw new Error(`Failed to refresh token: ${errText}`);
  }

  const tokens: XeroTokenResponse = await tokenRes.json();

  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresIn: tokens.expires_in,
  };
}

// ---------------------------------------------------------------------------
// Data fetching
// ---------------------------------------------------------------------------

export async function* fetchInvoices(
  accessToken: string,
  tenantId: string
): AsyncGenerator<XeroInvoice[], void, unknown> {
  let page = 1;

  do {
    const response = await xeroFetch<{ Invoices: XeroInvoice[] }>(
      accessToken,
      tenantId,
      "/Invoices",
      { page: String(page), order: "UpdatedDateUTC DESC" }
    );

    const invoices = response.Invoices;
    if (invoices.length === 0) break;

    yield invoices;

    // Xero returns up to 100 per page
    if (invoices.length < 100) break;
    page++;
  } while (true);
}

/**
 * Every sales invoice and sales credit note dated in one calendar month.
 * Filtered server-side, so a month is one or two pages rather than the whole
 * ledger. Credit notes come back in the invoice shape (they share it).
 */
export async function fetchSalesDocumentsForMonth(
  accessToken: string,
  tenantId: string,
  month: string // yyyy-MM
): Promise<{ invoices: XeroInvoice[]; creditNotes: XeroInvoice[] }> {
  const [y, m] = month.split("-").map(Number);
  const next = new Date(y, m, 1);
  const range = `Date>=DateTime(${y},${String(m).padStart(2, "0")},01) AND Date<DateTime(${next.getFullYear()},${String(next.getMonth() + 1).padStart(2, "0")},01)`;
  const pageAll = async (path: string, key: "Invoices" | "CreditNotes", type: string) => {
    const out: XeroInvoice[] = [];
    for (let page = 1; ; page++) {
      const res = await xeroFetch<Record<string, XeroInvoice[]>>(accessToken, tenantId, path, {
        where: `Type=="${type}" AND ${range}`,
        page: String(page),
      });
      const rows = res[key] ?? [];
      out.push(...rows);
      if (rows.length < 100) break;
    }
    return out;
  };
  const [invoices, creditNotes] = await Promise.all([
    pageAll("/Invoices", "Invoices", "ACCREC"),
    pageAll("/CreditNotes", "CreditNotes", "ACCRECCREDIT"),
  ]);
  return { invoices, creditNotes };
}

export async function* fetchExpenses(
  accessToken: string,
  tenantId: string
): AsyncGenerator<XeroExpense[], void, unknown> {
  let page = 1;

  do {
    const response = await xeroFetch<{ BankTransactions: XeroExpense[] }>(
      accessToken,
      tenantId,
      "/BankTransactions",
      { page: String(page), where: 'Type=="SPEND"' }
    );

    const expenses = response.BankTransactions;
    if (expenses.length === 0) break;

    yield expenses;

    if (expenses.length < 100) break;
    page++;
  } while (true);
}

export interface XeroRepeatingInvoice {
  RepeatingInvoiceID: string;
  Type: string; // ACCREC | ACCPAY
  Status: string; // DRAFT | AUTHORISED | DELETED
  Contact: {
    ContactID: string;
    Name: string;
  };
  Schedule: {
    Period?: number;
    Unit?: string; // WEEKLY | MONTHLY | YEARLY
    NextScheduledDate?: string; // "/Date(1234567890000)/" or ISO
    NextScheduledDateString?: string;
  };
  SubTotal: number;
  TotalTax: number;
  Total: number;
  CurrencyCode: string;
  Reference?: string;
  LineItems?: XeroLineItem[];
}

export async function fetchRepeatingInvoices(
  accessToken: string,
  tenantId: string
): Promise<XeroRepeatingInvoice[]> {
  const response = await xeroFetch<{ RepeatingInvoices: XeroRepeatingInvoice[] }>(
    accessToken,
    tenantId,
    "/RepeatingInvoices",
  );
  return response.RepeatingInvoices ?? [];
}

export async function* fetchContacts(
  accessToken: string,
  tenantId: string
): AsyncGenerator<XeroContact[], void, unknown> {
  let page = 1;

  do {
    const response = await xeroFetch<{ Contacts: XeroContact[] }>(
      accessToken,
      tenantId,
      "/Contacts",
      { page: String(page) }
    );

    const contacts = response.Contacts;
    if (contacts.length === 0) break;

    yield contacts;

    if (contacts.length < 100) break;
    page++;
  } while (true);
}

export async function testConnection(
  accessToken: string,
  tenantId: string
): Promise<{ success: boolean; orgName?: string; error?: string }> {
  try {
    const response = await xeroFetch<{ Organisations: XeroOrganisation[] }>(
      accessToken,
      tenantId,
      "/Organisation"
    );

    const org = response.Organisations[0];
    return { success: true, orgName: org?.Name };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Connection failed";
    return { success: false, error: message };
  }
}
