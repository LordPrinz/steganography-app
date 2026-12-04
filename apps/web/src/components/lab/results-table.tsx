import { Check, X } from "lucide-react";
import { SeriesKey } from "@/components/lab/series-style.tsx";
import { formatBer, formatMs, formatPsnr, formatSsim, type VariantRow } from "@/lib/lab-results.ts";
import { cn } from "@/lib/utils.ts";

const NUM = "px-3 py-2 text-right tabular-nums whitespace-nowrap";

/** Every method x attack run with its numbers: the exact values behind the charts. */
export function ResultsTable({
  rows,
  showChannelBer,
  showMethod,
}: {
  rows: VariantRow[];
  showChannelBer: boolean;
  showMethod: boolean;
}) {
  return (
    <section
      aria-label="Results by attack, scrolls sideways on narrow screens"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be keyboard reachable
      tabIndex={0}
      className="max-h-[36rem] overflow-auto rounded-lg border outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <table className="w-full min-w-[44rem] border-collapse text-sm">
        <caption className="sr-only">
          Each row is one method under one attack: whether the message survived, the bit error rate
          and the quality of the attacked image against the cover.
        </caption>
        <thead className="sticky top-0 z-10 bg-muted text-xs text-muted-foreground">
          <tr className="text-left">
            {showMethod && (
              <th scope="col" className="px-3 py-2 font-medium">
                Method
              </th>
            )}
            <th scope="col" className="px-3 py-2 font-medium">
              Attack
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              Message
            </th>
            <th scope="col" className={cn(NUM, "font-medium")}>
              BER
            </th>
            {showChannelBer && (
              <th scope="col" className={cn(NUM, "font-medium")}>
                Channel BER
              </th>
            )}
            <th scope="col" className={cn(NUM, "font-medium")}>
              PSNR
            </th>
            <th scope="col" className={cn(NUM, "font-medium")}>
              SSIM
            </th>
            <th scope="col" className={cn(NUM, "font-medium")}>
              Time
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => {
            const newMethod = showMethod && rows[i - 1]?.series.id !== row.series.id;
            return (
              <tr
                key={row.key}
                className={cn("border-t", newMethod && i > 0 && "border-t-foreground/25")}
              >
                {showMethod && (
                  <th scope="row" className="px-3 py-2 text-left font-medium whitespace-nowrap">
                    <span className="flex items-center gap-2">
                      <SeriesKey index={row.series.index} />
                      {row.series.label}
                    </span>
                  </th>
                )}
                <td className="px-3 py-2">{row.attack}</td>
                <td className="px-3 py-2 whitespace-nowrap">
                  {row.success ? (
                    <span className="inline-flex items-center gap-1.5">
                      <Check className="size-3.5" aria-hidden />
                      Recovered
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-destructive">
                      <X className="size-3.5" aria-hidden />
                      Lost
                    </span>
                  )}
                </td>
                <td className={NUM}>{formatBer(row.ber)}</td>
                {showChannelBer && (
                  <td className={NUM}>
                    {row.channelBer === null ? "n/a" : formatBer(row.channelBer)}
                  </td>
                )}
                <td className={NUM}>{formatPsnr(row.psnr)}</td>
                <td className={NUM}>{formatSsim(row.ssim)}</td>
                <td className={NUM}>{formatMs(row.timeMs)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
