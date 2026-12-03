import { cn } from "@/lib/utils.ts";

/** Message bytes used of the image's capacity for one method, updated as the user types. */
export function CapacityMeter({ used, capacity }: { used: number; capacity: number }) {
  const ratio = capacity === 0 ? (used > 0 ? 1 : 0) : Math.min(1, used / capacity);
  const over = used > capacity;
  const tone = over ? "bg-destructive" : ratio > 0.9 ? "bg-amber-500" : "bg-primary";

  return (
    <div className="flex flex-col gap-1">
      <meter
        className="sr-only"
        min={0}
        max={Math.max(capacity, 1)}
        value={Math.min(used, capacity)}
      >
        {used} of {capacity} bytes
      </meter>
      <div aria-hidden className="h-2 w-full overflow-hidden rounded-full bg-muted">
        <div
          className={cn("h-full rounded-full transition-[width]", tone)}
          style={{ width: `${ratio * 100}%` }}
        />
      </div>
      <p
        className={cn(
          "flex justify-between text-xs tabular-nums",
          over ? "text-destructive" : "text-muted-foreground",
        )}
        aria-live="polite"
      >
        <span>
          {used.toLocaleString()} / {capacity.toLocaleString()} bytes
        </span>
        <span>
          {over
            ? `${(used - capacity).toLocaleString()} bytes too long`
            : capacity === 0
              ? "This image is too small for this method"
              : `${(capacity - used).toLocaleString()} left`}
        </span>
      </p>
    </div>
  );
}
