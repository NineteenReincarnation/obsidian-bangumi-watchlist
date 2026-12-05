import { ApiError, type Account, type Bangumi } from "../api/bangumi";
import type { MetadataStore } from "../cache/metadataCache";
import type { Anime, Status, SyncField, SyncValues } from "../domain/anime";
import type { Catalog } from "../vault/catalog";
import { planProgress, planThrough, pushProgress, watchedCount, type ProgressPlan } from "./progressSync";

export interface Conflict {
  id: number;
  field: SyncField;
  local: string;
  remote: string;
  reason?: string;
}

interface Baseline extends SyncValues {verifiedEpisodes?: boolean}
interface Pending {account?: number; from: SyncValues; goal: SyncValues; through?: number}
type Decision = "pull" | "push" | "equal" | "conflict";

export function compare<T>(local: T | undefined, remote: T | undefined, baseline: T | undefined): Decision {
  if (local === remote) return "equal";
  if (local === undefined) return "pull";
  if (remote === undefined) return "conflict";
  if (baseline === undefined) return "conflict";
  if (local === baseline) return "pull";
  if (remote === baseline) return "push";
  return "conflict";
}

const fields: SyncField[] = ["status", "watched_eps"];
function syncValues(anime: Anime): SyncValues { return {status: anime.status, watched_eps: anime.watched_eps}; }
function shown(value: string | number | undefined): string { return value === undefined ? "无" : String(value); }

export class CollectionSync {
  readonly conflicts = new Map<string, Conflict>();
  private identity?: Account;

  constructor(private readonly api: Bangumi, private readonly state: MetadataStore,
    private readonly catalog: Catalog,
    private readonly secretName: string, private readonly active: () => boolean) {}

  private baselineKey(account: Account, id: number): string { return "baseline:" + account.id + ":" + id; }
  private pendingKey(id: number): string { return "pending:" + id; }
  private episodeKey(account: Account, id: number): string { return "episodes-write:" + account.id + ":" + id; }

  private setConflict(id: number, field: SyncField, local: string | number | undefined,
    remote: string | number | undefined, reason?: string): void {
    this.conflicts.set(id + ":" + field, {id, field, local: shown(local), remote: shown(remote), reason});
  }

  pending(id: number): boolean { return !!this.state.read<Pending>(this.pendingKey(id)); }

  async account(): Promise<Account> {
    const account = this.identity ?? await this.api.me();
    if (!this.active()) throw new Error("操作已结束。");
    this.state.write("account:" + this.secretName, account.id);
    this.identity = account;
    return account;
  }

  markThrough(id: number, through: number, syncEnabled: boolean): Promise<string> {
    const current = this.catalog.find(id);
    if (!current || !Number.isSafeInteger(through) || through < 1 || current.total_eps && through > current.total_eps) {
      throw new Error("请选择有效的集数。");
    }
    return this.edit(id, {watched_eps: Math.max(current.watched_eps ?? 0, through)}, syncEnabled, through);
  }

  async edit(id: number, changes: SyncValues, syncEnabled: boolean, through?: number): Promise<string> {
    const current = this.catalog.find(id);
    if (!current) throw new Error("找不到番剧笔记。");
    const pending = this.state.read<Pending>(this.pendingKey(id));
    const account = this.state.read<number>("account:" + this.secretName);
    if (pending?.account !== undefined && account !== undefined && pending.account !== account) {
      throw new Error("此笔记有另一个 Bangumi 账号的待同步修改。");
    }
    if (changes.watched_eps !== undefined && account !== undefined &&
        this.state.read(this.episodeKey({id: account, username: ""}, id))) {
      throw new Error("请先重试上一笔进度同步。");
    }
    const expected = syncValues(current);
    const goal = {...pending?.goal, ...changes};
    const prefix = Math.max(through ?? 0, pending?.through ?? 0) || undefined;
    if (syncEnabled) this.state.write(this.pendingKey(id), {account: pending?.account ?? account, from: pending?.from ?? expected, goal, through: prefix});
    try {
      await this.catalog.patch(id, changes, expected);
    } catch (error) {
      if (syncEnabled && this.active()) this.state.write(this.pendingKey(id), pending ?? null);
      throw error;
    }
    if (!syncEnabled) return "已保存到笔记。";
    try {
      const identity = await this.account();
      const remote = await this.api.entry(identity, id);
      await this.reconcile(identity, id, remote);
      return this.pending(id) ? "已保存到笔记，等待处理同步差异。" : "本地和 Bangumi 已同步。";
    } catch (error) {
      return "已保存到笔记，等待同步。" + (error instanceof Error ? " " + error.message : "");
    }
  }

  async add(anime: Anime, status: Status, syncEnabled: boolean): Promise<string> {
    const existing = this.catalog.find(anime.bgm_id);
    if (!existing) {
      await this.catalog.upsert({...anime, status, watched_eps: 0});
    } else {
      await this.catalog.patch(anime.bgm_id, {cover: anime.cover, originalTitle: anime.originalTitle,
        releaseDate: anime.releaseDate, summary: anime.summary, total_eps: anime.total_eps});
    }
    if (!syncEnabled) {
      if (existing) await this.catalog.patch(anime.bgm_id, {status});
      return "已保存番剧笔记。";
    }
    if (!existing) {
      const account = this.state.read<number>("account:" + this.secretName);
      this.state.write(this.pendingKey(anime.bgm_id), {account, from: {}, goal: {status}});
      try {
        const identity = await this.account();
        const remote = await this.api.entry(identity, anime.bgm_id);
        if (remote) {
          await this.catalog.patch(anime.bgm_id, {status: remote.status, watched_eps: remote.watched_eps});
          this.state.write(this.baselineKey(identity, anime.bgm_id), syncValues(remote));
          this.state.write(this.pendingKey(anime.bgm_id), null);
          return await this.edit(anime.bgm_id, {status}, true);
        }
        await this.reconcile(identity, anime.bgm_id, undefined);
        return "已创建笔记并收藏到 Bangumi。";
      } catch (error) {
        return "已创建番剧笔记，等待同步。" + (error instanceof Error ? " " + error.message : "");
      }
    }
    return this.edit(anime.bgm_id, {status}, true);
  }

  async sync(): Promise<string> {
    await this.catalog.ready();
    const account = await this.account();
    const remote = new Map((await this.api.collections(account)).map(item => [item.bgm_id, item]));
    this.conflicts.clear();
    const ids = new Set([...remote.keys(), ...this.catalog.all().map(anime => anime.bgm_id)]);
    let failures = 0;
    let firstFailure = "";
    let checked = 0;
    for (const id of ids) {
      if (!this.active()) throw new Error("操作已结束。");
      try {
        const item = remote.get(id) ?? (this.pending(id) ? await this.api.entry(account, id) : undefined);
        await this.reconcile(account, id, item);
      } catch (error) {
        if (error instanceof ApiError && [0, 401, 403, 429].includes(error.status)) throw error;
        failures++;
        firstFailure ||= error instanceof Error ? error.message : String(error);
      }
      if (++checked % 25 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
    return "已检查 " + ids.size + " 部番剧，" + this.conflicts.size + " 项需处理。" +
      (failures ? " " + failures + " 项失败，首项：" + firstFailure : "");
  }

  private async reconcile(account: Account, id: number, remote?: Anime,
    resolution?: {field: SyncField; side: "local" | "remote"; confirmedEpisodes?: number[]}): Promise<void> {
    const local = this.catalog.find(id);
    const baselineKey = this.baselineKey(account, id);
    const pendingKey = this.pendingKey(id);
    const episodeKey = this.episodeKey(account, id);
    const baseline = this.state.read<Baseline>(baselineKey) ?? {};
    const pending = this.state.read<Pending>(pendingKey);
    if (pending?.account !== undefined && pending.account !== account.id) {
      this.setConflict(id, "status", local?.status, remote?.status, "另一账号有待同步修改，请切回原账号。");
      return;
    }
    if (!local) {
      if (!remote) return;
      await this.catalog.upsert(remote);
      const initial = syncValues(remote);
      this.catalog.afterSave(() => this.state.write(baselineKey, initial));
      if (remote.status === "在看") {
        const watched = watchedCount(await this.api.episodes(id, true));
        await this.catalog.patch(id, {watched_eps: watched}, syncValues(remote));
        this.catalog.afterSave(() => this.state.write(baselineKey, {...initial, watched_eps: watched, verifiedEpisodes: true}));
      }
      return;
    }
    if (!remote) {
      if (local.status && (pending?.goal.status && !baseline.status || resolution?.side === "local")) {
        await this.api.setStatus(id, local.status, false);
        this.state.write(baselineKey, {status: local.status, watched_eps: 0});
        remote = await this.api.entry(account, id);
        if (!remote) throw new Error("Bangumi 已收到收藏请求，暂时无法回读。");
      } else {
        if (baseline.status || local.status) this.setConflict(id, "status", local.status, undefined, "Bangumi 没有这部番的收藏。");
        return;
      }
    }
    const expected = syncValues(local);
    const patch: Partial<Anime> = {title: remote.title === "Bangumi " + id ? undefined : remote.title, cover: remote.cover,
      total_eps: remote.total_eps, originalTitle: remote.originalTitle, releaseDate: remote.releaseDate,
      summary: remote.summary, rating: remote.rating};
    const nextBaseline = {...baseline};
    const remaining = {...pending?.goal};
    const changes: Partial<SyncValues> = {};
    const explicitProgress = resolution?.field === "watched_eps" && resolution.side === "local";
    const storedPlan = explicitProgress ? undefined : this.state.read<ProgressPlan>(episodeKey);
    let episodes: Awaited<ReturnType<Bangumi["episodes"]>> | undefined;
    if (storedPlan || pending?.goal.watched_eps !== undefined || resolution?.field === "watched_eps" ||
        local.status === "在看" || (baseline.verifiedEpisodes && remote.watched_eps !== baseline.watched_eps) ||
        local.watched_eps !== undefined && baseline.watched_eps !== undefined && local.watched_eps !== baseline.watched_eps) {
      episodes = await this.api.episodes(id, true);
      remote = {...remote, watched_eps: watchedCount(episodes)};
    }

    let progressAligned = false;
    for (const field of fields) {
      const lhs = local[field];
      const rhs = remote[field];
      const original = baseline[field] ?? pending?.from[field];
      const choice = resolution?.field === field ? resolution.side : undefined;
      let decision = compare(lhs, rhs, original);
      if (choice === "local" && lhs !== undefined) decision = lhs === rhs ? "equal" : "push";
      if (choice === "remote" && rhs !== undefined) decision = lhs === rhs ? "equal" : "pull";
      const markPrefix = field === "watched_eps" && choice !== "remote" ? pending?.through : undefined;
      if (field === "watched_eps" && (storedPlan || markPrefix) && choice !== "remote") {
        decision = "push";
      }
      const appliedRange = markPrefix !== undefined && storedPlan !== undefined && storedPlan.to === lhs;
      if (pending?.goal[field] !== undefined && lhs !== pending.goal[field] && !choice && !appliedRange &&
          (lhs === pending.from[field] || markPrefix !== undefined)) {
        this.setConflict(id, field, lhs, rhs, "上次本地编辑未完成，请保留本地或采用 Bangumi 值。");
        continue;
      }
      let confirmedCount: number | undefined;
      if (decision === "push" && field === "watched_eps" && typeof lhs === "number") {
        episodes ??= await this.api.episodes(id, true);
        let plan: ProgressPlan;
        try {
          plan = storedPlan ?? (markPrefix !== undefined ? planThrough(episodes, markPrefix, lhs) : planProgress(episodes, lhs));
        } catch (error) {
          this.setConflict(id, field, lhs, rhs, error instanceof Error ? error.message : String(error));
          continue;
        }
        if (plan.to < plan.from && !storedPlan && !resolution?.confirmedEpisodes) {
          this.setConflict(id, field, lhs, rhs, "降低进度需要确认撤销的章节。");
          continue;
        }
        if (resolution?.confirmedEpisodes && plan.ids.join(",") !== resolution.confirmedEpisodes.join(",")) {
          throw new Error("远端章节已变化，请重新核对将撤销的集数。");
        }
        try {
          if (explicitProgress) this.state.write(episodeKey, null);
          const target = markPrefix !== undefined ? plan.to : lhs;
          await pushProgress(this.api, this.state, episodeKey, id, episodes, target,
            !!storedPlan || !!resolution?.confirmedEpisodes, plan);
          confirmedCount = plan.to;
        } catch (error) {
          if (error instanceof ApiError) throw error;
          this.setConflict(id, field, lhs, rhs, error instanceof Error ? error.message : String(error));
          continue;
        }
      } else if (decision === "push" && field === "status" && typeof lhs === "string") {
        await this.api.setStatus(id, lhs as Status, true);
      } else if (decision === "conflict") {
        this.setConflict(id, field, lhs, rhs);
        continue;
      }
      if (field === "status") {
        const value = (decision === "pull" ? rhs : lhs) as Status | undefined;
        nextBaseline.status = value;
        if (decision === "pull") changes.status = value;
      } else {
        const value = confirmedCount ?? (decision === "pull" ? rhs : lhs) as number | undefined;
        nextBaseline.watched_eps = value;
        if (decision === "pull" || confirmedCount !== undefined && value !== lhs) changes.watched_eps = value;
        if (episodes) nextBaseline.verifiedEpisodes = true;
        progressAligned = true;
      }
      delete remaining[field];
      this.conflicts.delete(id + ":" + field);
    }
    await this.catalog.patch(id, {...patch, ...changes}, expected);
    if (!this.active()) return;
    this.catalog.afterSave(() => {
      this.state.write(baselineKey, nextBaseline);
      if (progressAligned) this.state.write(episodeKey, null);
      this.state.write(pendingKey, Object.keys(remaining).length ? {account: account.id,
        from: pending?.from ?? {}, goal: remaining, through: remaining.watched_eps === undefined ? undefined : pending?.through} : null);
    });
  }

  async previewDecrease(id: number): Promise<{ids: number[]; positions: number[]}> {
    await this.account();
    const local = this.catalog.find(id)?.watched_eps;
    if (local === undefined || this.state.read<Pending>(this.pendingKey(id))?.through) return {ids: [], positions: []};
    const episodes = await this.api.episodes(id, true);
    const plan = planProgress(episodes, local);
    return plan.to < plan.from
      ? {ids: plan.ids, positions: episodes.filter(ep => plan.ids.includes(ep.id)).map(ep => ep.position)}
      : {ids: [], positions: []};
  }

  async resolve(conflict: Conflict, side: "local" | "remote", confirmedEpisodes?: number[]): Promise<string> {
    const account = await this.account();
    const remote = await this.api.entry(account, conflict.id);
    if (!remote && side === "remote") {
      if (this.pending(conflict.id)) throw new Error("请先处理或提交本地待同步操作。");
      return "已保留本地笔记。";
    }
    await this.reconcile(account, conflict.id, remote, {field: conflict.field, side, confirmedEpisodes});
    return this.conflicts.has(conflict.id + ":" + conflict.field) ? "差异仍需处理。" : "已处理差异。";
  }
}
