import type { App } from "obsidian";
import { freshFor } from "../cache/metadataCache";
import { weekdays } from "../domain/anime";
import type { Runtime } from "../runtime";
import { backlog, openNote, progressLabel, type Report } from "./airingAndProgress";

export function renderCalendar(el: HTMLElement, app: App, runtime: Runtime, report: Report): void {
  const calendar = runtime.airing.calendar();
  if (!calendar) {
    el.createEl("p", {cls: "bangumi-muted", text: "本机还没有放送表。点击「刷新放送」获取。"});
    return;
  }
  el.createEl("p", {cls: "bangumi-muted",
    text: "更新于 " + new Date(calendar.time).toLocaleString() + (Date.now() - calendar.time >= freshFor ? " · 缓存已过期" : "")});
  const days = el.createDiv({cls: "bangumi-week"});
  const localById = new Map(runtime.index.all().map(note => [note.anime.bgm_id, note]));
  for (const [index, day] of weekdays.entries()) {
    const group = days.createEl("section", {cls: "bangumi-day"});
    group.createEl("h3", {text: day});
    const entries = calendar.value.filter(entry => entry.weekday === index + 1);
    if (!entries.length) group.createEl("p", {cls: "bangumi-muted", text: "暂无排播"});
    for (const {anime} of entries) {
      const row = group.createDiv({cls: "bangumi-calendar-row"});
      const duplicate = runtime.index.pathsFor(anime.bgm_id).length > 1;
      const note = localById.get(anime.bgm_id);
      if (note && !duplicate) {
        const title = row.createEl("button", {cls: "bangumi-title", text: note.anime.title});
        title.addEventListener("click", () => report(openNote(app, note.file)));
        const info = row.createDiv({cls: "bangumi-meta"});
        if (note.anime.status) info.createSpan({text: note.anime.status});
        const progress = progressLabel(note.anime, runtime);
        if (progress) info.createSpan({cls: backlog(note.anime) > 0 ? "bangumi-update" : "", text: progress});
        if (note.anime.status === "在看" && runtime.settings.airing) {
          const plus = row.createEl("button", {cls: "bangumi-plus", text: "+1", attr: {"aria-label": note.anime.title + " 已看加一集"}});
          plus.disabled = runtime.busy || !!note.anime.total_eps && (note.anime.watched_eps ?? 0) >= note.anime.total_eps;
          plus.addEventListener("click", () => report(runtime.run(() => runtime.collections.edit(note.anime.bgm_id,
            {watched_eps: (runtime.index.find(note.anime.bgm_id)?.anime.watched_eps ?? 0) + 1}, runtime.settings.sync))));
        }
      } else {
        row.createEl("a", {text: anime.title, href: "https://bgm.tv/subject/" + anime.bgm_id,
          cls: "external-link", attr: {rel: "noopener", target: "_blank"}});
        if (duplicate) row.createSpan({cls: "bangumi-update", text: " · 重复条目 ID"});
      }
    }
  }
}
