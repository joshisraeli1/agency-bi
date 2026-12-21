import Link from "next/link";
import { GRAINS, type Grain } from "@/lib/analytics/period-buckets";

/**
 * Daily / Weekly / Monthly, at the top of a sales page. Kept in the URL (`by`)
 * so it survives the timeframe links and a refresh, and drives every
 * deals-created and meetings-booked chart on the page at once.
 */
export function GrainToggle({
  grain,
  path,
  params = {},
}: {
  grain: Grain;
  path: string;
  /** Other query params to keep, e.g. the timeframe. */
  params?: Record<string, string>;
}) {
  return (
    <div className="flex items-center rounded-md border" role="group" aria-label="Deals and meetings by">
      {GRAINS.map((g, i) => (
        <Link
          key={g.key}
          href={`${path}?${new URLSearchParams({ ...params, by: g.key })}`}
          scroll={false}
          className={`px-3 py-1.5 text-sm ${g.key === grain ? "bg-foreground text-background" : "hover:bg-muted"} ${
            i === 0 ? "rounded-l-md" : ""
          } ${i === GRAINS.length - 1 ? "rounded-r-md" : ""}`}
        >
          {g.label}
        </Link>
      ))}
    </div>
  );
}
