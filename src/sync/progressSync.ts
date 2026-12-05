import type { Bangumi } from "../api/bangumi";
import type { MetadataStore } from "../cache/metadataCache";
import type { Episode } from "../domain/anime";

export interface ProgressPlan {
  from: number;
  to: number;
  ids: number[];
  before: number[];
}

export function watchedCount(episodes: Episode[]): number {
  return episodes.filter(episode => episode.state === 2).length;
}

export function planProgress(episodes: Episode[], target: number): ProgressPlan {
  const from = watchedCount(episodes);
  if (target > episodes.length) throw new Error("Bangumi 的本篇章节数量不足，已保留本地进度。");
  const selected = target >= from
    ? episodes.filter(episode => episode.state !== 2).slice(0, target - from)
    : episodes.filter(episode => episode.state === 2).slice(target);
  return {from, to: target, ids: selected.map(episode => episode.id), before: selected.map(episode => episode.state ?? 0)};
}

export function planThrough(episodes: Episode[], through: number, minimum: number): ProgressPlan {
  if (through > episodes.length || minimum > episodes.length) {
    throw new Error("Bangumi 还没有录入所选的本篇章节，已保留本地进度。");
  }
  const from = watchedCount(episodes);
  const prefix = episodes.slice(0, through).filter(episode => episode.state !== 2);
  const extra = Math.max(0, minimum - from - prefix.length);
  const selected = [...prefix, ...episodes.slice(through).filter(episode => episode.state !== 2).slice(0, extra)];
  return {from, to: from + selected.length, ids: selected.map(episode => episode.id), before: selected.map(episode => episode.state ?? 0)};
}

export async function pushProgress(api: Bangumi, state: MetadataStore, key: string, id: number,
  episodes: Episode[], target: number, allowDecrease: boolean, prepared?: ProgressPlan): Promise<void> {
  let plan = state.read<ProgressPlan>(key);
  if (plan && plan.to !== target) throw new Error("本地进度已改变，请先解决待同步的章节变更。");
  plan ??= prepared ?? planProgress(episodes, target);
  if (target < plan.from && !allowDecrease) throw new Error("降低远端进度需要确认撤销的章节。");
  if (!plan.ids.length) return;
  const desired = plan.to > plan.from ? 2 : 0;
  const pending: number[] = [];
  const byId = new Map(episodes.map(episode => [episode.id, episode]));
  for (const [index, id] of plan.ids.entries()) {
    const actual = byId.get(id)?.state;
    if (actual === desired) continue;
    if (actual !== plan.before[index]) throw new Error("Bangumi 对应章节的收藏已改变，请处理进度冲突。");
    pending.push(id);
  }
  const resultingCount = watchedCount(episodes) + (desired === 2 ? pending.length : -pending.length);
  if (resultingCount !== target) throw new Error("Bangumi 还修改了其他章节，请核对同步差异后再提交。");
  if (pending.length) {
    // Persist the exact episode IDs before sending a request with an uncertain outcome.
    state.write(key, plan);
    await api.setEpisodes(id, pending, desired === 2);
  }
  const verified = await api.episodes(id, true);
  const verifiedById = new Map(verified.map(episode => [episode.id, episode.state]));
  if (plan.ids.some(id => verifiedById.get(id) !== desired) || watchedCount(verified) !== target) {
    throw new Error("Bangumi 已看章节有所变化，请重新同步并核对进度。");
  }
}
