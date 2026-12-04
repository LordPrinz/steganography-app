import { SeriesKey } from "@/components/lab/series-style.tsx";
import { formatBytes } from "@/lib/format.ts";
import {
  formatBer,
  formatMs,
  formatPsnr,
  formatSsim,
  type MethodScore,
} from "@/lib/lab-results.ts";

/** Per method: how many attacks it survived, and what embedding cost the image. */
export function MethodSummary({ scores }: { scores: MethodScore[] }) {
  return (
    <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
      {scores.map((m) => (
        <li key={m.series.id} className="flex flex-col gap-3 rounded-xl border p-4">
          <div className="flex items-center gap-2 font-medium">
            <SeriesKey index={m.series.index} />
            {m.series.label}
          </div>
          <p className="flex items-baseline gap-2">
            <span className="text-3xl font-semibold tabular-nums">
              {m.survived}
              <span className="text-lg font-normal text-muted-foreground"> / {m.attacked}</span>
            </span>
            <span className="text-sm text-muted-foreground">
              {m.attacked === 0 ? "no attacks run" : "attacks survived"}
            </span>
          </p>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
            <Stat label="Capacity" value={formatBytes(m.capacityBytes)} />
            <Stat
              label="Mean BER under attack"
              value={m.meanBer === null ? "n/a" : formatBer(m.meanBer)}
            />
            <Stat label="Stego PSNR" value={formatPsnr(m.stegoPsnr)} />
            <Stat label="Stego SSIM" value={formatSsim(m.stegoSsim)} />
            <Stat label="Encode time" value={formatMs(m.encodeMs)} />
            <Stat
              label="Without attack"
              value={m.baselineOk === null ? "not run" : m.baselineOk ? "Recovered" : "Lost"}
            />
          </dl>
        </li>
      ))}
    </ul>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-medium tabular-nums">{value}</dd>
    </div>
  );
}
