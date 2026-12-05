export const statuses = ["想看", "看过", "在看", "搁置", "抛弃"] as const;
export type Status = typeof statuses[number];
export const weekdays = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"] as const;

export interface Anime {
  bgm_id: number;
  title: string;
  cover?: string;
  originalTitle?: string;
  releaseDate?: string;
  summary?: string;
  status?: Status;
  watched_eps?: number;
  total_eps?: number;
  aired_eps?: number;
  air_weekday?: number;
  rating?: number;
  watched_date?: string;
}

export interface Episode {
  id: number;
  position: number;
  date: string;
  state?: number;
}

export interface CalendarEntry {
  weekday: number;
  anime: Anime;
}

export const remoteKeys = ["title", "cover", "originalTitle", "releaseDate", "summary", "status", "watched_eps", "total_eps", "aired_eps", "air_weekday", "rating"] as const;
export const keys = ["bgm_id", "title", "cover", "status", "watched_eps", "total_eps", "aired_eps", "air_weekday", "rating", "watched_date"] as const;
export type Key = typeof keys[number];
export type SyncField = "status" | "watched_eps";
export type SyncValues = Pick<Anime, SyncField>;

export function count(value: unknown): number | undefined {
  const n = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

export function websiteImage(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  try {
    const input = value.trim();
    const url = new URL(input.startsWith("//") ? "https:" + input : input);
    if (!["lain.bgm.tv", "lain.bgm38.tv", "lain.chii.in", "img.bgm.tv"].includes(url.hostname) ||
        url.username || url.password || url.port || !["http:", "https:"].includes(url.protocol)) return undefined;
    url.protocol = "https:";
    return url.href;
  } catch {
    return undefined;
  }
}

export function weekdayValue(raw: unknown): number | undefined {
  const weekday = count(raw) ?? (typeof raw === "string" ? weekdays.findIndex(day => raw === day || raw === day.replace("周", "星期")) + 1 : 0);
  return weekday >= 1 && weekday <= 7 ? weekday : undefined;
}

export function airedEstimate(episodes: Episode[], today: string): { aired: number; dated: number; incomplete: boolean; todayScheduled: boolean } {
  let aired = 0;
  let dated = 0;
  let incomplete = episodes.length === 0;
  let todayScheduled = false;
  for (const ep of new Map(episodes.map(ep => [ep.id, ep])).values()) {
    const day = new Date(ep.date + "T00:00:00Z");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ep.date) || !Number.isFinite(+day) || day.toISOString().slice(0, 10) !== ep.date) {
      incomplete = true;
      continue;
    }
    dated++;
    if (ep.date < today) aired++;
    if (ep.date === today) {
      todayScheduled = true;
      incomplete = true;
    }
  }
  return { aired, dated, incomplete, todayScheduled };
}
