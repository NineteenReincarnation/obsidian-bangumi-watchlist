export function watchedDate(value: unknown): string {
  if (value instanceof Date && Number.isFinite(+value)) return value.toISOString().slice(0, 10);
  return typeof value === "string" ? value.trim() : "";
}

export function dateKey(value: string): string {
  const components = /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/.exec(value.trim());
  if (!components || Number(components[2]) < 1 || Number(components[2]) > 12) return "";
  const month = components[1] + "-" + components[2].padStart(2, "0");
  if (!components[3]) return month;
  const key = month + "-" + components[3].padStart(2, "0");
  const day = new Date(key + "T00:00:00Z");
  return Number.isFinite(+day) && day.toISOString().slice(0, 10) === key ? key : "";
}

export function monthDays(year: number, month: number): {offset: number; length: number} {
  const first = new Date(0);
  first.setUTCFullYear(year, month - 1, 1);
  const last = new Date(0);
  last.setUTCFullYear(year, month, 0);
  return {offset: (first.getUTCDay() + 6) % 7, length: last.getUTCDate()};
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
