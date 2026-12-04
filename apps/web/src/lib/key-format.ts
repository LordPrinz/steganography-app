/** A timestamp from the API as the user reads it, in their time zone unless `timeZone` says otherwise. */
export function formatDateTime(iso: string, timeZone?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Unknown";
  // Two formatters: the one-call "dateStyle + timeStyle" joiner differs between ICU versions.
  const day = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone }).format(date);
  const time = new Intl.DateTimeFormat("en-GB", { timeStyle: "short", timeZone }).format(date);
  return `${day}, ${time}`;
}
