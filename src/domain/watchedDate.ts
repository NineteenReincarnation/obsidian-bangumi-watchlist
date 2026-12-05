export function watchedDate(value: unknown): string {
  if (value instanceof Date && Number.isFinite(+value)) return value.toISOString().slice(0, 10);
  return typeof value === "string" ? value.trim() : "";
}

export function dateKey(value: string): string {
  if (!/^\d{4}-(0[1-9]|1[0-2])(?:-\d{2})?$/.test(value)) return "";
  if (value.length === 7) return value;
  const day = new Date(value + "T00:00:00Z");
  return Number.isFinite(+day) && day.toISOString().slice(0, 10) === value ? value : "";
}

export function matchesDate(value: string, query: string, missing: boolean): boolean {
  if (missing) return value === "";
  if (!query) return true;
  const date = dateKey(query);
  return date ? dateKey(value).startsWith(date) : value.toLocaleLowerCase().includes(query.toLocaleLowerCase());
}

export function todayInZone(zone: string, now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en", {timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit"}).formatToParts(now);
  return ["year", "month", "day"].map(type => parts.find(part => part.type === type)?.value).join("-");
}
