"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { AlertTriangle, ArrowRight } from "lucide-react";
import { formatCurrency } from "@/lib/utils";
import type { AccountRow, PnlVariance, DivisionReconciliation } from "@/lib/analytics/pnl-variance";
import type { InvoiceGap, DivisionGap, GapKind } from "@/lib/analytics/invoice-gap";

const TONE: Record<AccountRow["tone"], string> = {
  neutral: "text-muted-foreground",
  watch: "text-amber-700 dark:text-amber-500",
  alert: "text-red-600 dark:text-red-500",
};

const signed = (n: number) =>
  `${n > 0 ? "+" : n < 0 ? "−" : ""}${formatCurrency(Math.abs(n))}`;

/**
 * Colour says whether a movement is GOOD, not whether it went up.
 *
 * Revenue rising and cost falling are both green; revenue falling and cost
 * rising are both red. Colouring by direction alone would paint a cost blowout
 * the same green as a sales month, which is the opposite of useful. The sign is
 * printed either way, so the colour reinforces rather than carries the meaning.
 */
function changeTone(delta: number, section: AccountRow["section"]): string {
  if (delta === 0) return "text-muted-foreground";
  const good = section === "revenue" ? delta > 0 : delta < 0;
  return good ? "text-green-700 dark:text-green-400" : "text-red-700 dark:text-red-400";
}

function Rows({
  rows,
  showAll,
}: {
  rows: AccountRow[];
  showAll: boolean;
}) {
  // Quiet accounts are kept but collapsed: a page that hides them cannot be
  // reconciled against the P&L, and a page that leads with them buries the
  // movements worth reading.
  const shown = showAll ? rows : rows.filter((r) => r.tone !== "neutral" || Math.abs(r.delta) > 0);
  return (
    <>
      {shown.map((r) => (
        <tr key={r.account} className="border-b align-top">
          <td className="py-2 px-3">
            <div className="font-medium">{r.account}</div>
            {r.division !== "Shared/Overhead" && (
              <div className="text-xs text-muted-foreground">{r.division}</div>
            )}
          </td>
          <td className="text-right py-2 px-3 tabular-nums">{formatCurrency(r.current)}</td>
          <td className="text-right py-2 px-3 tabular-nums text-muted-foreground">
            {formatCurrency(r.prior)}
          </td>
          <td className={`text-right py-2 px-3 tabular-nums font-medium ${changeTone(r.delta, r.section)}`}>
            {signed(r.delta)}
            {r.deltaPercent !== null && r.delta !== 0 && (
              <div className="text-xs font-normal opacity-70">
                {r.deltaPercent > 0 ? "+" : "−"}
                {Math.abs(r.deltaPercent)}%
              </div>
            )}
          </td>
          <td className="py-2 px-3 text-sm max-w-[34em] space-y-1">
            <p className={TONE[r.tone]}>{r.note}</p>
            {(r.won.length > 0 || r.lost.length > 0) && (
              <p className="text-muted-foreground">
                {r.won.length > 0 && (
                  <>Won {r.won.map((c) => `${c.name} ${formatCurrency(c.amount)}`).join(", ")}. </>
                )}
                {r.lost.length > 0 && (
                  <>Lost {r.lost.map((c) => `${c.name} ${formatCurrency(c.amount)}`).join(", ")}.</>
                )}
              </p>
            )}
          </td>
        </tr>
      ))}
    </>
  );
}

type GapState = { status: "idle" } | { status: "loading" } | { status: "error"; message: string } | { status: "done"; data: InvoiceGap };

const GAP_LABEL: Record<GapKind, string> = {
  not_invoiced: "Not invoiced",
  under_invoiced: "Under-invoiced",
  over_invoiced: "Over-invoiced",
  credited: "Credit note",
  not_in_hubspot: "Not in HubSpot",
  likely_alias: "Name mismatch",
};

function ClientGapList({ gap, unexplained }: { gap: DivisionGap; unexplained: number }) {
  const moving = gap.items.filter((i) => i.kind !== "likely_alias");
  const aliases = gap.items.filter((i) => i.kind === "likely_alias");
  const explained = moving.reduce((s, i) => s + i.delta, 0);
  const rest = unexplained - explained;
  if (gap.items.length === 0) {
    return (
      <p className="text-muted-foreground text-xs mt-2">
        Every HubSpot client in this division was invoiced its contracted amount. The gap is
        entries posted straight to the P&amp;L (journals, accruals), not a client.
      </p>
    );
  }
  return (
    <div className="mt-2 rounded-md border bg-background">
      <ul className="divide-y">
        {[...moving, ...aliases].map((i, n) => (
          <li key={`${i.client}-${i.kind}-${n}`} className="px-3 py-1.5">
            <div className="flex items-baseline justify-between gap-3">
              <span className="font-medium text-foreground truncate">
                {i.client}
                <span className="ml-2 text-xs font-normal text-muted-foreground">{GAP_LABEL[i.kind]}</span>
              </span>
              {i.kind !== "likely_alias" && (
                <span className={`tabular-nums shrink-0 ${i.delta < 0 ? "text-red-700 dark:text-red-400" : "text-green-700 dark:text-green-400"}`}>
                  {i.delta < 0 ? "−" : "+"}
                  {formatCurrency(Math.abs(i.delta))}
                </span>
              )}
            </div>
            <p className="text-xs text-muted-foreground">{i.note}</p>
          </li>
        ))}
      </ul>
      {Math.abs(rest) >= 500 && (
        <p className="text-xs text-muted-foreground border-t px-3 py-1.5">
          These clients account for {explained < 0 ? "−" : "+"}
          {formatCurrency(Math.abs(explained))} of the gap. The other {formatCurrency(Math.abs(rest))} was
          posted straight to the P&amp;L (journals, accruals) rather than invoiced.
        </p>
      )}
    </div>
  );
}

function ReconciliationRow({
  r,
  gap,
  onFind,
}: {
  r: DivisionReconciliation;
  gap: GapState;
  onFind: () => void;
}) {
  const division = gap.status === "done" ? gap.data.divisions.find((d) => d.division === r.division) : undefined;
  return (
    <tr className="border-b bg-muted/40">
      <td className="py-2 px-3 font-medium">{r.division}</td>
      <td className="text-right py-2 px-3 tabular-nums font-medium">
        {formatCurrency(r.xeroRevenue)}
      </td>
      <td className="text-right py-2 px-3 tabular-nums text-muted-foreground" colSpan={2}>
        HubSpot {formatCurrency(r.hubspotMrr)}
      </td>
      <td className="py-2 px-3 text-sm max-w-[34em] space-y-1">
        {/* Lead with what is comparable, not the gross gap. Most of the
            difference is revenue HubSpot was never going to hold, and saying
            "Xero billed $18,274 more" first makes a reconciled division read
            as a broken one. */}
        <p className="text-muted-foreground">
          {(r.creator > 0 || r.oneOff > 0) && (
            <>
              Of {formatCurrency(r.xeroRevenue)} billed,
              {r.creator > 0 && ` ${formatCurrency(r.creator)} is creator revenue`}
              {r.creator > 0 && r.oneOff > 0 && " and"}
              {r.oneOff > 0 && ` ${formatCurrency(r.oneOff)} is one-off project work`}
              {" "}— neither is ever held in HubSpot. That leaves{" "}
              <span className="font-medium text-foreground">{formatCurrency(r.comparable)}</span>{" "}
              comparable against HubSpot&apos;s {formatCurrency(r.hubspotMrr)}.{" "}
            </>
          )}
          {Math.abs(r.unexplained) < 500 ? (
            <span className="text-green-700 dark:text-green-400">
              They reconcile to within {formatCurrency(Math.abs(r.unexplained))} — nothing to chase.
            </span>
          ) : r.unexplained > 0 ? (
            <span className={Math.abs(r.unexplained) > 20000 ? "text-amber-700 dark:text-amber-500" : ""}>
              Xero is {formatCurrency(r.unexplained)} ahead — timing, part-months, or work billed
              without a deal behind it.
            </span>
          ) : (
            <span className={Math.abs(r.unexplained) > 20000 ? "text-amber-700 dark:text-amber-500" : ""}>
              HubSpot is {formatCurrency(Math.abs(r.unexplained))} ahead, which usually means a
              retainer that did not invoice this month.
            </span>
          )}
        </p>
        {Math.abs(r.unexplained) >= 500 &&
          (division ? (
            <ClientGapList gap={division} unexplained={r.unexplained} />
          ) : gap.status === "loading" ? (
            <p className="text-xs text-muted-foreground">Checking {r.division} invoices in Xero…</p>
          ) : gap.status === "error" ? (
            <p className="text-xs text-red-700 dark:text-red-400">Couldn&apos;t reach Xero: {gap.message}</p>
          ) : gap.status === "idle" ? (
            <button onClick={onFind} className="text-xs font-medium text-primary hover:underline">
              Which clients? →
            </button>
          ) : null)}
      </td>
    </tr>
  );
}

export function PnlVarianceView({ data }: { data: PnlVariance }) {
  const router = useRouter();
  const [showAll, setShowAll] = useState(false);
  // One Xero call answers every division, so it is fetched once per month shown.
  const [gap, setGap] = useState<GapState>({ status: "idle" });
  const [gapMonth, setGapMonth] = useState(data.month);
  if (gapMonth !== data.month) {
    setGapMonth(data.month);
    setGap({ status: "idle" });
  }
  const findClients = async () => {
    setGap({ status: "loading" });
    try {
      const res = await fetch(`/api/pnl/invoice-gap?month=${data.month}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
      setGap({ status: "done", data: body as InvoiceGap });
    } catch (e) {
      setGap({ status: "error", message: e instanceof Error ? e.message : "unknown error" });
    }
  };
  const needsLook = [...data.revenue, ...data.costs].filter((r) => r.tone !== "neutral").length;

  // Revenue is grouped by division so the HubSpot comparison can sit with the
  // accounts it is actually about, rather than in a table of its own.
  const divisions = [...new Set(data.revenue.map((r) => r.division))];
  const reconByDivision = new Map(data.reconciliation.map((r) => [r.division, r]));

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-3xl font-bold">P&amp;L Analysis</h1>
          <p className="text-muted-foreground mt-1 max-w-3xl">
            Every Xero account for {data.monthLabel} against {data.priorLabel}, with what the
            movement looks like — and, for revenue, whether Xero and HubSpot agree.
          </p>
        </div>
        <select
          value={data.month}
          onChange={(e) => router.push(`/pnl?month=${e.target.value}`)}
          className="h-9 rounded-md border bg-background px-3 text-sm shrink-0"
        >
          {data.available.map((m) => (
            <option key={m.month} value={m.month}>
              {m.label}
              {m.likelyOpen ? " — still open" : ""}
            </option>
          ))}
        </select>
      </div>

      {data.health.likelyOpen && (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/5 p-4">
          <p className="text-sm font-medium flex items-center gap-2">
            <AlertTriangle className="h-4 w-4" />
            {data.monthLabel} is not closed yet
          </p>
          <p className="text-muted-foreground text-sm mt-1">
            {data.health.reason}. Every figure below is partial, and the margin it implies is not
            real. Compare a closed month unless you are specifically checking what has posted so
            far.
          </p>
        </div>
      )}

      {data.priorHealth.likelyOpen && !data.health.likelyOpen && (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/5 p-4">
          <p className="text-sm font-medium">The comparison month is incomplete</p>
          <p className="text-muted-foreground text-sm mt-1">
            {data.priorLabel} {data.priorHealth.reason}, so every movement below is measured against
            a partial month and will overstate the change.
          </p>
        </div>
      )}

      <div className="flex items-center justify-between gap-4 flex-wrap">
        <p className="text-sm">
          <span className="text-2xl font-semibold tabular-nums">{needsLook}</span>
          <span className="text-muted-foreground ml-2">
            account{needsLook === 1 ? "" : "s"} worth a look · {data.revenue.length + data.costs.length}{" "}
            in total
          </span>
        </p>
        <p className="text-xs text-muted-foreground">
          <span className="text-green-700 dark:text-green-400 font-medium">Green</span> is good for
          the business and{" "}
          <span className="text-red-700 dark:text-red-400 font-medium">red</span> is not — so on
          costs the colours invert, and a cost falling reads green.
        </p>
        <button
          onClick={() => setShowAll((v) => !v)}
          className="text-sm rounded-md border px-3 py-1.5 hover:bg-muted"
        >
          {showAll ? "Hide unchanged accounts" : "Show every account"}
        </button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Revenue</CardTitle>
          <p className="text-muted-foreground text-sm mt-1">
            Grouped by the division each account belongs to in Xero. The shaded row compares that
            division&apos;s billed revenue against what HubSpot has under contract.
          </p>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-muted-foreground">
                  <th className="text-left font-medium py-2 px-3">Account</th>
                  <th className="text-right font-medium py-2 px-3">{data.monthLabel}</th>
                  <th className="text-right font-medium py-2 px-3">{data.priorLabel}</th>
                  <th className="text-right font-medium py-2 px-3">Change</th>
                  <th className="text-left font-medium py-2 px-3">What it looks like</th>
                </tr>
              </thead>
              <tbody>
                {divisions.map((division) => {
                  const rows = data.revenue.filter((r) => r.division === division);
                  const recon = reconByDivision.get(division);
                  return (
                    <>
                      <Rows key={division} rows={rows} showAll={showAll} />
                      {recon && <ReconciliationRow key={`${division}-recon`} r={recon} gap={gap} onFind={findClients} />}
                    </>
                  );
                })}
                <tr className="font-semibold">
                  <td className="py-2 px-3">Total revenue</td>
                  <td className="text-right py-2 px-3 tabular-nums">
                    {formatCurrency(data.totals.revenue.current)}
                  </td>
                  <td className="text-right py-2 px-3 tabular-nums text-muted-foreground">
                    {formatCurrency(data.totals.revenue.prior)}
                  </td>
                  <td
                    className={`text-right py-2 px-3 tabular-nums ${changeTone(
                      data.totals.revenue.current - data.totals.revenue.prior,
                      "revenue"
                    )}`}
                  >
                    {signed(data.totals.revenue.current - data.totals.revenue.prior)}
                  </td>
                  <td />
                </tr>
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Costs</CardTitle>
          <p className="text-muted-foreground text-sm mt-1">
            Ranked by how much each account moved, largest first — a 500% swing on a $240 account is
            noise, and a 4% slip on payroll is not.
          </p>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-muted-foreground">
                  <th className="text-left font-medium py-2 px-3">Account</th>
                  <th className="text-right font-medium py-2 px-3">{data.monthLabel}</th>
                  <th className="text-right font-medium py-2 px-3">{data.priorLabel}</th>
                  <th className="text-right font-medium py-2 px-3">Change</th>
                  <th className="text-left font-medium py-2 px-3">What it looks like</th>
                </tr>
              </thead>
              <tbody>
                <Rows rows={data.costs} showAll={showAll} />
                <tr className="font-semibold">
                  <td className="py-2 px-3">Total cost</td>
                  <td className="text-right py-2 px-3 tabular-nums">
                    {formatCurrency(data.totals.cost.current)}
                  </td>
                  <td className="text-right py-2 px-3 tabular-nums text-muted-foreground">
                    {formatCurrency(data.totals.cost.prior)}
                  </td>
                  <td
                    className={`text-right py-2 px-3 tabular-nums ${changeTone(
                      data.totals.cost.current - data.totals.cost.prior,
                      "cost"
                    )}`}
                  >
                    {signed(data.totals.cost.current - data.totals.cost.prior)}
                  </td>
                  <td />
                </tr>
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {data.unmatchedXero.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Billed in Xero, not in HubSpot</CardTitle>
            <p className="text-muted-foreground text-sm mt-1">
              {data.unmatchedXero.length} active repeating invoices with no HubSpot deal behind
              them, worth{" "}
              {formatCurrency(data.unmatchedXero.reduce((s2, c) => s2 + c.monthly, 0))} a month.
              Either the CRM is missing a deal, or the Xero contact name does not match one and
              needs an alias — the two look identical from here, so both are listed rather than
              guessed between.
            </p>
          </CardHeader>
          <CardContent>
            <ul className="space-y-1 text-sm">
              {data.unmatchedXero.map((c) => (
                <li key={`${c.name}-${c.monthly}`} className="flex justify-between gap-4">
                  <span>{c.name}</span>
                  <span className="tabular-nums shrink-0">{formatCurrency(c.monthly)}/mo</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      <p className="text-muted-foreground text-xs flex items-center gap-1.5">
        <ArrowRight className="h-3 w-3" />
        Costs are the Xero figure for each account, so every row ties to the P&amp;L line. Nothing
        here is allocated or interpreted.
      </p>
    </div>
  );
}
