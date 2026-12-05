import type { App } from "obsidian";
import { freshFor } from "../cache/metadataCache";
import { weekdays, websiteImage } from "../domain/anime";
import type { Runtime } from "../runtime";
import { addProgressButtons, backlog, openAnime, progressLabel, type OpenModal, type Report } from "./airingAndProgress";
import { renderCover } from "./cover";

export function renderCalendar(el: HTMLElement, app: App, runtime: Runtime, report: Report, openModal: OpenModal): void {
  const calendar = runtime.airing.calendar();
  if (!calendar) {
    el.createEl("p", {cls: "bangumi-empty", text: runtime.airingIssue ?
      "暂时无法获取放送表。" : "正在加载每周放送表…"});
    return;
  }
  el.createEl("p", {cls: "bangumi-muted", text: "更新于 " + new Date(calendar.time).toLocaleString() +
    (Date.now() - calendar.time >= freshFor ? " · 缓存已过期" : "")});
  const days = el.createDiv({cls: "bangumi-week"});
  const local = new Map(runtime.catalog.all().map(anime => [anime.bgm_id, anime]));
  for (const [index, day] of weekdays.entries()) {
    const group = days.createEl("section", {cls: "bangumi-day"});
    group.createEl("h3", {text: day});
    const entries = calendar.value.filter(entry => entry.weekday === index + 1);
    if (!entries.length) group.createEl("p", {cls: "bangumi-muted", text: "暂无排播"});
    for (const {anime} of entries) {
      const known = local.get(anime.bgm_id);
      const row = group.createDiv({cls: "bangumi-calendar-row"});
      const entry = {...anime, ...known, cover: websiteImage(known?.cover) ?? anime.cover};
      renderCover(row, entry, runtime.showCovers);
      const info = row.createDiv({cls: "bangumi-card-main"});
      const title = info.createEl("button", {cls: "bangumi-title", text: entry.title});
      title.addEventListener("click", () => openAnime(app, entry, runtime.showCovers, openModal));
      if (!known) continue;
      const meta = info.createDiv({cls: "bangumi-meta"});
      if (known.status) meta.createSpan({text: known.status});
      const progress = progressLabel(known, runtime);
      if (progress) meta.createSpan({cls: backlog(known) > 0 ? "bangumi-update" : "", text: progress});
      if (known.status === "在看") addProgressButtons(info, app, known, runtime, report, openModal);
    }
  }
}
