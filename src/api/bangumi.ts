import { requestUrl } from "obsidian";
import { count, statuses, websiteImage, type Anime, type CalendarEntry, type Episode, type Status } from "../domain/anime";
import manifest from "../../manifest.json";

type Json = Record<string, unknown>;
export interface Account {id: number; username: string}
export class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function object(value: unknown): Json {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Bangumi 响应格式异常。");
  return value as Json;
}

function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error("Bangumi 响应列表格式异常。");
  return value;
}

function name(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function anime(value: unknown, fallback?: number): Anime {
  const row = object(value);
  const id = count(row.id) ?? fallback;
  if (!id) throw new Error("Bangumi 返回了无效条目 ID。");
  const images = row.images ? object(row.images) : {};
  const title = name(row.name_cn) || name(row.name) || "Bangumi " + id;
  const originalTitle = name(row.name);
  return {
    bgm_id: id,
    title,
    originalTitle: originalTitle && originalTitle !== title ? originalTitle : undefined,
    releaseDate: name(row.date) || name(row.air_date) || undefined,
    summary: (name(row.short_summary) || name(row.summary)).slice(0, 280) || undefined,
    cover: websiteImage(images.common) ?? websiteImage(images.medium) ?? websiteImage(images.large) ??
      websiteImage(images.small) ?? websiteImage(images.grid),
    total_eps: count(row.eps) || undefined,
  };
}

function episode(value: unknown, state?: number): Episode {
  const row = object(value);
  const id = count(row.id);
  const position = typeof row.ep === "number" && row.ep > 0 ? row.ep : Number(row.sort);
  if (!id || !Number.isFinite(position)) throw new Error("Bangumi 返回了无效的章节编号。");
  return {id, position, date: name(row.airdate), state};
}

function collection(value: unknown): Anime {
  const row = object(value);
  const id = count(row.subject_id);
  if (!id) throw new Error("Bangumi 返回了无效收藏。");
  const data = anime(row.subject ?? {}, id);
  return {...data, status: statuses[Number(row.type) - 1], watched_eps: count(row.ep_status), rating: count(row.rate)};
}

export class Bangumi {
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private readonly queue: Array<() => void> = [];
  private running = 0;
  private closed = false;
  private retryAfter = 0;

  constructor(private readonly token: string, private readonly active: () => boolean) {}

  close(): void {
    this.closed = true;
    for (const start of this.queue.splice(0)) start();
    this.inFlight.clear();
  }

  private async run(path: string, auth: boolean, method: string, body?: object): Promise<unknown> {
    if (this.running >= 3) await new Promise<void>(resolve => this.queue.push(resolve));
    if (this.closed || !this.active()) throw new Error("操作已结束。");
    this.running++;
    try {
      if (Date.now() < this.retryAfter) throw new ApiError(429, "Bangumi 请求过多，请稍后重试。");
      const headers: Record<string, string> = {
        "User-Agent": "NineteenReincarnation/BangumiWatchlist/" + manifest.version + " (https://github.com/NineteenReincarnation/obsidian-bangumi-watchlist)",
        Accept: "application/json",
      };
      if (auth) {
        if (!this.token) throw new ApiError(401, "请在插件设置中选择 Bangumi Access Token。");
        headers.Authorization = "Bearer " + this.token;
      }
      let response;
      try {
        response = await requestUrl({
          url: "https://api.bgm.tv" + path,
          method, headers, throw: false,
          contentType: body ? "application/json" : undefined,
          body: body ? JSON.stringify(body) : undefined,
        });
      } catch {
        throw new ApiError(0, "无法连接 Bangumi，请检查网络后重试。");
      }
      if (this.closed || !this.active()) throw new Error("操作已结束。");
      if (response.status === 401 || response.status === 403) throw new ApiError(response.status, "Bangumi 拒绝访问，请检查 Token 是否有效。");
      if (response.status === 429) {
        const retry = Object.entries(response.headers).find(([key]) => key.toLowerCase() === "retry-after")?.[1];
        const now = Date.now();
        const retryAt = retry && /^\d+$/.test(retry) ? now + 1000 * Number(retry) : Date.parse(retry ?? "");
        this.retryAfter = Math.max(this.retryAfter, Number.isFinite(retryAt) ? retryAt : now + 60_000);
        throw new ApiError(429, "Bangumi 请求过多，请在 " + new Date(this.retryAfter).toLocaleTimeString() + " 后重试。");
      }
      if (response.status < 200 || response.status >= 300) throw new ApiError(response.status, "Bangumi 请求失败（HTTP " + response.status + "）。");
      return response.status === 204 ? undefined : response.json as unknown;
    } finally {
      this.running--;
      this.queue.shift()?.();
    }
  }

  private request(path: string, auth = false, method = "GET", body?: object): Promise<unknown> {
    if (method !== "GET") return this.run(path, auth, method, body);
    const key = (auth ? "user:" : "public:") + path;
    const existing = this.inFlight.get(key);
    if (existing) return existing;
    const promise = this.run(path, auth, method).finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, promise);
    return promise;
  }

  private async pages(path: string, auth: boolean, limit: number): Promise<unknown[]> {
    const data: unknown[] = [];
    for (;;) {
      const page = object(await this.request(path + "&limit=" + limit + "&offset=" + data.length, auth));
      const rows = list(page.data);
      const total = count(page.total);
      if (total === undefined || !rows.length && data.length < total) throw new Error("Bangumi 分页数据不完整，请重试。");
      data.push(...rows);
      if (data.length >= total) return data;
    }
  }

  async me(): Promise<Account> {
    const body = object(await this.request("/v0/me", true));
    const id = count(body.id);
    const username = name(body.username);
    if (!id || !username) throw new Error("无法识别 Bangumi 账号。");
    return {id, username};
  }

  async collections(account: Account): Promise<Anime[]> {
    const path = "/v0/users/" + encodeURIComponent(account.username) + "/collections?subject_type=2";
    return (await this.pages(path, true, 50)).map(collection);
  }

  async entry(account: Account, id: number): Promise<Anime | undefined> {
    try {
      return collection(await this.request("/v0/users/" + encodeURIComponent(account.username) + "/collections/" + id, true));
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return undefined;
      throw error;
    }
  }

  async search(keyword: string, offset: number): Promise<{rows: Anime[]; more: boolean}> {
    const page = object(await this.request("/v0/search/subjects?limit=20&offset=" + offset, false, "POST",
      {keyword, filter: {type: [2]}}));
    const rows = list(page.data).map(item => anime(item));
    return {rows, more: offset + rows.length < (count(page.total) ?? 0)};
  }

  async calendar(): Promise<CalendarEntry[]> {
    const days = list(await this.request("/calendar"));
    const seen = new Set<number>();
    const items: CalendarEntry[] = [];
    for (const day of days) {
      const row = object(day);
      const weekday = count(object(row.weekday).id);
      if (!weekday || weekday > 7 || seen.has(weekday)) throw new Error("Bangumi 返回了无效的放送表。");
      seen.add(weekday);
      for (const item of list(row.items)) {
        if (object(item).type === 2) items.push({weekday, anime: anime(item)});
      }
    }
    if (seen.size !== 7) throw new Error("Bangumi 放送表不完整。");
    return items;
  }

  async episodes(id: number, personal: boolean): Promise<Episode[]> {
    const path = personal ? "/v0/users/-/collections/" + id + "/episodes?episode_type=0" : "/v0/episodes?subject_id=" + id + "&type=0";
    const rows = await this.pages(path, personal, personal ? 1000 : 200);
    const episodes = rows.map(row => {
      if (!personal) return episode(row);
      const item = object(row);
      const state = count(item.type);
      if (state === undefined || state > 3) throw new Error("Bangumi 返回了无效的章节收藏状态。");
      return episode(item.episode, state);
    });
    if (new Set(episodes.map(item => item.id)).size !== episodes.length) throw new Error("Bangumi 返回了重复章节，请重试。");
    return episodes.sort((a, b) => a.position - b.position || a.id - b.id);
  }

  async setStatus(id: number, status: Status, exists: boolean): Promise<void> {
    await this.request("/v0/users/-/collections/" + id, true, exists ? "PATCH" : "POST",
      {type: statuses.indexOf(status) + 1});
  }

  async setEpisodes(id: number, ids: number[], watched: boolean): Promise<void> {
    await this.request("/v0/users/-/collections/" + id + "/episodes", true, "PATCH",
      {episode_id: ids, type: watched ? 2 : 0});
  }
}
