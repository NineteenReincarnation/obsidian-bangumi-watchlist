import { ApiError, type Bangumi } from "../api/bangumi";
import { freshFor, type MetadataStore } from "../cache/metadataCache";
import { airedEstimate, type Anime, type CalendarEntry, type Episode } from "../domain/anime";
import { todayInZone } from "../domain/watchedDate";
import type { Settings } from "../settings/schema";

type AiringPatch = Pick<Anime, "aired_eps" | "air_weekday">;
export interface AiringResult {
  patches: Map<number, AiringPatch>;
  message: string;
  issue?: string;
}

const calendarKey = "calendar-v2";

export class AiringSync {
  constructor(private readonly api: Bangumi, private readonly state: MetadataStore,
    private readonly settings: Settings, private readonly active: () => boolean) {}

  calendar() {
    return this.state.cached<CalendarEntry[]>(calendarKey) ?? this.state.cached<CalendarEntry[]>("calendar");
  }

  private episodeKey(id: number): string { return "episodes:" + id; }

  knownEpisodeCount(id: number): number {
    return this.state.cached<Episode[]>(this.episodeKey(id))?.value.length ?? 0;
  }

  async episodeCount(id: number): Promise<number> {
    const entry = await this.state.fetch(this.episodeKey(id), false, () => this.api.episodes(id, false));
    return entry.value.length;
  }

  progress(id: number): {incomplete: boolean; stale: boolean; aired?: number; todayScheduled?: boolean} {
    const cached = this.state.cached<Episode[]>(this.episodeKey(id));
    if (!cached) return {incomplete: true, stale: true};
    const today = todayInZone(this.settings.timezone);
    const {dated, ...estimate} = airedEstimate(cached.value, today);
    return {...estimate, aired: dated ? estimate.aired : undefined,
      stale: Date.now() - cached.time >= freshFor || todayInZone(this.settings.timezone, new Date(cached.time)) !== today};
  }

  async refresh(entries: Anime[], force: boolean): Promise<AiringResult> {
    let calendar = this.calendar();
    let calendarError = "";
    try {
      calendar = await this.state.fetch(calendarKey, force, () => this.api.calendar());
    } catch (error) {
      calendarError = error instanceof Error ? error.message : String(error);
    }
    const patches = new Map<number, AiringPatch>();
    if (!this.settings.airing) {
      return {patches, message: calendarError || "已更新每周放送表。", issue: calendarError || undefined};
    }
    const days = new Map(calendar?.value.map(item => [item.anime.bgm_id, item.weekday]));
    const today = todayInZone(this.settings.timezone);
    let failures = 0;
    let completed = 0;
    let firstFailure = calendarError;
    const queue = entries.filter(anime => anime.status === "在看" || days.has(anime.bgm_id) ||
      anime.status === "想看" && (anime.watched_eps ?? 0) > 0);
    let stopped = false;
    await Promise.all(Array.from({length: Math.min(3, queue.length)}, async () => {
      while (queue.length && this.active() && !stopped) {
        const local = queue.shift()!;
        const id = local.bgm_id;
        const weekday = calendarError ? undefined : days.get(id);
        try {
          const ended = !!local.total_eps && local.aired_eps === local.total_eps && !days.has(id);
          if (!force && ended) continue;
          const episodes = await this.state.fetch(this.episodeKey(id), force, () => this.api.episodes(id, false));
          const {aired, incomplete, dated} = airedEstimate(episodes.value, today);
          const estimate = !dated || incomplete && (local.aired_eps ?? 0) > aired ? undefined : aired;
          if (estimate !== undefined && estimate !== local.aired_eps || weekday !== undefined && weekday !== local.air_weekday) {
            patches.set(id, {aired_eps: estimate, air_weekday: weekday});
          }
          completed++;
        } catch (error) {
          if (weekday !== undefined && weekday !== local.air_weekday) patches.set(id, {air_weekday: weekday});
          failures++;
          firstFailure ||= error instanceof Error ? error.message : String(error);
          if (error instanceof ApiError && [0, 429].includes(error.status)) stopped = true;
        }
      }
    }));
    const failuresTotal = failures + queue.length + Number(!!calendarError);
    const issue = firstFailure ? failuresTotal + " 项放送数据未能更新。 " + firstFailure : undefined;
    const message = calendarError ? "已检查 " + completed + " 部番剧的播出进度。" :
      "已更新放送表和 " + completed + " 部番剧的播出进度。";
    return {patches, issue, message: message + (issue ? " " + issue : "")};
  }
}
