import { ApiError, type Bangumi } from "../api/bangumi";
import { freshFor, type MetadataStore } from "../cache/metadataCache";
import { airedEstimate, type CalendarEntry, type Episode } from "../domain/anime";
import { todayInZone } from "../domain/watchedDate";
import type { Settings } from "../settings/schema";
import type { NoteIndex } from "../vault/noteIndex";
import type { NoteManager } from "../vault/noteManager";

export class AiringSync {
  constructor(private readonly api: Bangumi, private readonly state: MetadataStore,
    private readonly settings: Settings, private readonly index: NoteIndex,
    private readonly notes: NoteManager, private readonly active: () => boolean) {}

  calendar() { return this.state.cached<CalendarEntry[]>("calendar"); }

  progress(id: number): {incomplete: boolean; stale: boolean; aired?: number; todayScheduled?: boolean} {
    const cached = this.state.cached<Episode[]>("episodes:" + id);
    if (!cached) return {incomplete: true, stale: true};
    const today = todayInZone(this.settings.timezone);
    return {...airedEstimate(cached.value, today), stale: Date.now() - cached.time >= freshFor ||
      todayInZone(this.settings.timezone, new Date(cached.time)) !== today};
  }

  async refresh(): Promise<string> {
    await this.index.ready();
    let calendar = this.calendar();
    let calendarError = "";
    try {
      calendar = await this.state.fetch("calendar", true, () => this.api.calendar());
    } catch (error) {
      calendarError = error instanceof Error ? error.message : String(error);
      if (error instanceof ApiError && [0, 429].includes(error.status)) throw error;
    }
    const days = new Map(calendar?.value.map(item => [item.anime.bgm_id, item.weekday]));
    const confirmedCalendar = calendarError === "";
    if (!this.settings.airing) {
      if (calendarError) throw new Error(calendarError);
      return "已刷新每周放送表。";
    }
    const candidates = new Set(this.index.all().filter(({anime}) =>
      anime.status === "在看" || days.has(anime.bgm_id)).map(({anime}) => anime.bgm_id));
    const today = todayInZone(this.settings.timezone);
    let failures = 0;
    let completed = 0;
    let firstFailure = calendarError;
    const queue = [...candidates];
    let stopped = false;
    await Promise.all(Array.from({length: Math.min(3, queue.length)}, async () => {
      while (queue.length && this.active() && !stopped) {
        const id = queue.shift()!;
        try {
          const local = this.index.find(id)?.anime;
          if (!local) continue;
          const episodes = await this.state.fetch("episodes:" + id, true, () => this.api.episodes(id, false));
          const {aired, incomplete} = airedEstimate(episodes.value, today);
          const air = incomplete && (local.aired_eps ?? 0) > aired || episodes.value.length === 0 ? undefined : aired;
          await this.notes.patch(id, {aired_eps: air, air_weekday: confirmedCalendar ? days.get(id) : undefined});
          completed++;
        } catch (error) {
          failures++;
          firstFailure ||= error instanceof Error ? error.message : String(error);
          if (error instanceof ApiError && [0, 429].includes(error.status)) stopped = true;
        }
      }
    }));
    return "已刷新 " + completed + " 部番剧的播出进度。" +
      (firstFailure ? " " + (failures + queue.length + Number(!!calendarError)) + " 项未更新。 " + firstFailure : "");
  }
}
