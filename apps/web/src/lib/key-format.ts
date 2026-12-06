/** A timestamp from the API as the user reads it, in their time zone unless `timeZone` says otherwise. */
export function formatDateTime(iso: string, timeZone?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Unknown";
  // Two formatters: the one-call "dateStyle + timeStyle" joiner differs between ICU versions.
  const day = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone }).format(date);
  const time = new Intl.DateTimeFormat("en-GB", { timeStyle: "short", timeZone }).format(date);
  return `${day}, ${time}`;
}

export type KeyVersionStatus = "active" | "retired" | "revoked";

const KEY_VERSION_LABELS: Record<KeyVersionStatus, string> = {
  active: "Active",
  retired: "Retired (readable)",
  revoked: "Revoked",
};

/** The badge text of a key version. */
export function keyVersionLabel(status: KeyVersionStatus): string {
  return KEY_VERSION_LABELS[status];
}
