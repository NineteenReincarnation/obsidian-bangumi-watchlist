import { Component, MarkdownRenderer, Modal, Setting, type App } from "obsidian";
import { statuses, weekdays, type Anime, type Status } from "../domain/anime";
import { dateKey, matchesDate } from "../domain/watchedDate";
import type { Runtime } from "../runtime";
import type { CatalogEntry } from "../vault/catalogFormat";
import type { Conflict } from "../sync/collectionSync";
import { renderCover } from "./cover";
import { watchDatePicker } from "./watchDatePicker";
import { episodePicker } from "./episodePicker";

export interface Filters {name: string; status: string; updates: boolean; weekday: string; date: string; missingDate: boolean; sort: string; page: number}
export type Report = (task: Promise<unknown>) => void;
export type OpenModal = (modal: Modal) => void;
const pageSize = 24;
export const initialFilters: Filters = {name: "", status: "", updates: false, weekday: "", date: "", missingDate: false, sort: "updates", page: 0};

export function backlog(anime: Anime): number {
  return anime.aired_eps === undefined ? 0 : Math.max(0, anime.aired_eps - (anime.watched_eps ?? 0));
}

export function progressLabel(anime: Anime, runtime: Runtime): string {
  if (!runtime.settings.airing) return "";
  if (anime.aired_eps === undefined) return anime.status === "在看" ? "播出进度待查" : "";
  const ended = !!anime.total_eps && anime.aired_eps === anime.total_eps;
  const info = ended ? undefined : runtime.airing.progress(anime.bgm_id);
  const lag = backlog(anime);
  const updated = lag > 0 ? "落后 " + lag + " 集" :
    info?.incomplete || info?.stale ? "播出待确认" : anime.aired_eps === 0 ? "尚未播出" : "已追平";
  return updated + (info?.todayScheduled ? " · 今日排播" : "") + (info?.stale ? " · 缓存" : "");
}

function select(el: HTMLElement, label: string, options: Array<[string, string]>, selected: string,
  change: (value: string) => void): HTMLSelectElement {
  const input = el.createEl("select", {attr: {"aria-label": label}});
  for (const [value, text] of options) input.createEl("option", {text, value});
  input.value = selected;
  input.addEventListener("change", () => change(input.value));
  return input;
}

function checkbox(el: HTMLElement, label: string, selected: boolean, change: (value: boolean) => void): void {
  const wrapper = el.createEl("label", {cls: "bangumi-toggle"});
  const input = wrapper.createEl("input", {type: "checkbox"});
  input.checked = selected;
  input.addEventListener("change", () => change(input.checked));
  wrapper.createSpan({text: label});
}

export function mountFilters(el: HTMLElement, runtime: Runtime, filters: Filters, changed: () => void): void {
  const update = <K extends keyof Filters>(key: K, value: Filters[K]) => {
    filters[key] = value;
    filters.page = 0;
    changed();
  };
  const search = el.createEl("input", {type: "search", placeholder: "搜索清单", attr: {"aria-label": "搜索清单"}});
  search.value = filters.name;
  search.addEventListener("input", () => update("name", search.value.trim().toLocaleLowerCase()));
  select(el, "观看状态", [["", "全部状态"], ...statuses.map((status): [string, string] => [status, status])],
    filters.status, value => update("status", value));
  select(el, "放送日", [["", "全部放送日"], ...weekdays.map((day, i): [string, string] => [String(i + 1), day])],
    filters.weekday, value => update("weekday", value));
  select(el, "排序", [
    ...(runtime.settings.airing ? [["updates", "按落后集数"] as [string, string]] : []),
    ["title", "按标题"], ["day", "按放送日"], ["date", "按观看时间"],
  ], runtime.settings.airing || filters.sort !== "updates" ? filters.sort : "title", value => update("sort", value));
  const dates = el.createDiv({cls: "bangumi-filters-secondary"});
  const date = dates.createEl("input", {type: "search", placeholder: "观看年月或备注", attr: {"aria-label": "观看时间"}});
  date.value = filters.date;
  date.addEventListener("input", () => update("date", date.value.trim()));
  checkbox(dates, "未填写时间", filters.missingDate, value => update("missingDate", value));
  if (runtime.settings.airing) checkbox(dates, "有未看更新", filters.updates, value => update("updates", value));
}

export function renderLibrary(el: HTMLElement, app: App, runtime: Runtime, all: CatalogEntry[], filters: Filters, redraw: () => void,
  report: Report, openModal: OpenModal): void {
  const shown = all.filter(anime =>
    (!filters.name || [anime.title, anime.originalTitle, String(anime.bgm_id)].some(value => value?.toLocaleLowerCase().includes(filters.name)))
    && (!filters.status || anime.status === filters.status)
    && (!filters.updates || !runtime.settings.airing || backlog(anime) > 0)
    && (!filters.weekday || anime.air_weekday === Number(filters.weekday))
    && matchesDate(anime.watched_date ?? "", filters.date, filters.missingDate));
  shown.sort((lhs, rhs) => {
    let order = 0;
    if (filters.sort === "updates" && runtime.settings.airing) order = backlog(rhs) - backlog(lhs);
    if (filters.sort === "day") order = (lhs.air_weekday ?? 8) - (rhs.air_weekday ?? 8);
    if (filters.sort === "date") order = dateKey(rhs.watched_date ?? "").localeCompare(dateKey(lhs.watched_date ?? "")) ||
      Number(!!rhs.watched_date) - Number(!!lhs.watched_date) ||
      (lhs.watched_date ?? "").localeCompare(rhs.watched_date ?? "");
    return order || lhs.title.localeCompare(rhs.title, "zh") || lhs.bgm_id - rhs.bgm_id;
  });
  if (!shown.length) {
    let message = all.length ? "没有符合条件的番剧。" : "清单还是空的。可以搜索添加，也可以同步已有收藏。";
    if (filters.updates && all.length) {
      if (runtime.airingBusy) message = "正在检查播出进度，已找到的更新会自动显示。";
      else if (all.some(anime => anime.status === "在看" && anime.aired_eps === undefined)) {
        message = "暂未发现待补番剧，部分番剧还没有可用的播出进度。";
      } else if (!all.some(anime => backlog(anime) > 0)) message = "目前没有待补的更新。";
    }
    el.createEl("p", {cls: "bangumi-empty", text: message});
    return;
  }
  const lastPage = Math.ceil(shown.length / pageSize) - 1;
  filters.page = Math.min(filters.page, lastPage);
  const list = el.createDiv({cls: "bangumi-grid"});
  for (const anime of shown.slice(filters.page * pageSize, (filters.page + 1) * pageSize)) {
    renderCard(list, app, runtime, anime, report, openModal);
  }
  if (lastPage > 0) {
    const controls = el.createDiv({cls: "bangumi-toolbar bangumi-pagination"});
    const back = controls.createEl("button", {text: "上一页"});
    back.disabled = filters.page === 0;
    back.addEventListener("click", () => { filters.page--; redraw(); });
    controls.createSpan({text: (filters.page + 1) + " / " + (lastPage + 1) + " 页 · " + shown.length + " 部"});
    const next = controls.createEl("button", {text: "下一页"});
    next.disabled = filters.page === lastPage;
    next.addEventListener("click", () => { filters.page++; redraw(); });
  }
}

function renderCard(el: HTMLElement, app: App, runtime: Runtime, anime: CatalogEntry,
  report: Report, openModal: OpenModal): void {
  const id = anime.bgm_id;
  const card = el.createEl("article", {cls: "bangumi-card"});
  const head = card.createDiv({cls: "bangumi-card-head"});
  renderCover(head, anime, runtime.showCovers);
  const first = head.createDiv({cls: "bangumi-card-main"});
  const name = first.createEl("button", {cls: "bangumi-title", text: anime.title, attr: {title: anime.title}});
  name.addEventListener("click", () => openAnime(app, anime, runtime.showCovers, openModal));
  const summary = first.createDiv({cls: "bangumi-meta"});
  if (anime.air_weekday) summary.createSpan({text: weekdays[anime.air_weekday - 1]});
  if (anime.releaseDate) summary.createSpan({text: anime.releaseDate});
  if (anime.rating) summary.createSpan({text: "评分 " + anime.rating});
  if (runtime.settings.sync && runtime.collections.pending(id)) summary.createSpan({text: "待同步"});
  const progress = first.createDiv({cls: "bangumi-progress"});
  progress.createSpan({text: (anime.watched_eps ?? 0) + " / " + (anime.total_eps || "—") + " 集"});
  const label = progressLabel(anime, runtime);
  if (label) progress.createSpan({cls: backlog(anime) > 0 ? "bangumi-update" : "bangumi-muted", text: label});
  if (anime.total_eps) first.createEl("progress", {
    attr: {max: String(anime.total_eps), value: String(Math.min(anime.total_eps, anime.watched_eps ?? 0)), "aria-label": "观看进度"},
  });
  const actions = card.createDiv({cls: "bangumi-card-actions"});
  const status = select(actions, anime.title + " 观看状态", [
    ...(!anime.status ? [["", "选择状态"] as [string, string]] : []),
    ...statuses.map((value): [string, string] => [value, value]),
  ], anime.status ?? "", value => {
    if (value) report(runtime.run(() => runtime.collections.edit(id, {status: value as Status}, runtime.settings.sync)));
  });
  status.disabled = runtime.busy;
  const date = actions.createEl("button", {text: dateKey(anime.watched_date ?? "") || anime.watched_date || "观看时间",
    attr: {"aria-label": "选择 " + anime.title + " 的观看时间"}});
  date.disabled = runtime.busy;
  date.addEventListener("click", () => {
    const modal = watchDatePicker(app, anime, runtime.settings.timezone, value => {
      modal.close();
      report(runtime.run(() => runtime.catalog.editWatchedDate(id, value)));
    });
    openModal(modal);
  });
  addProgressButtons(actions, app, anime, runtime, report, openModal);
}

export function addProgressButtons(container: HTMLElement, app: App, anime: Anime, runtime: Runtime,
  report: Report, openModal: OpenModal): void {
  const actions = container.createDiv({cls: "bangumi-episode-actions"});
  const range = actions.createEl("button", {text: "选集", attr: {"aria-label": "批量标记 " + anime.title + " 的集数"}});
  range.disabled = runtime.busy;
  range.addEventListener("click", () => {
    const modal = episodePicker(app, anime, runtime, through => {
      modal.close();
      report(runtime.run(() => runtime.collections.markThrough(anime.bgm_id, through, runtime.settings.sync)));
    });
    openModal(modal);
  });
  const button = actions.createEl("button", {text: "+1", cls: "bangumi-plus",
    attr: {"aria-label": anime.title + " 已看加一集"}});
  button.disabled = runtime.busy || !!anime.total_eps && (anime.watched_eps ?? 0) >= anime.total_eps;
  button.addEventListener("click", () => report(runtime.run(() => {
    const current = runtime.catalog.find(anime.bgm_id)?.watched_eps ?? 0;
    return runtime.collections.edit(anime.bgm_id, {watched_eps: current + 1}, runtime.settings.sync);
  })));
}

export function openAnime(app: App, anime: CatalogEntry, showCovers: boolean, openModal: OpenModal): void {
  const modal = new Modal(app).setTitle(anime.title);
  const component = new Component();
  component.load();
  modal.onClose = () => component.unload();
  const details = modal.contentEl.createDiv({cls: "bangumi-detail"});
  const lead = details.createDiv({cls: "bangumi-card-head"});
  renderCover(lead, anime, showCovers);
  const copy = lead.createDiv({cls: "bangumi-card-main"});
  if (anime.originalTitle) copy.createEl("p", {cls: "bangumi-muted", text: anime.originalTitle});
  const meta = [anime.releaseDate, anime.total_eps && anime.total_eps + " 集", anime.rating && "个人评分 " + anime.rating].filter(Boolean);
  if (meta.length) copy.createEl("p", {cls: "bangumi-meta", text: meta.join(" · ")});
  if (anime.summary) copy.createEl("p", {text: anime.summary});
  copy.createEl("a", {cls: "external-link", text: "Bangumi 条目", href: "https://bgm.tv/subject/" + anime.bgm_id,
    attr: {target: "_blank", rel: "noopener"}});
  for (const legacy of anime.legacy ?? []) {
    if (!legacy.body.trim() && !legacy.properties) continue;
    const section = details.createEl("section", {cls: "bangumi-legacy"});
    section.createEl("h4", {text: "旧笔记"});
    if (legacy.properties) {
      const properties = section.createEl("dl");
      for (const [key, value] of Object.entries(legacy.properties)) {
        properties.createEl("dt", {text: key});
        properties.createEl("dd", {text: typeof value === "string" ? value : JSON.stringify(value)});
      }
    }
    if (legacy.body.trim()) void MarkdownRenderer.render(app, legacy.body, section.createDiv(), legacy.path, component)
      .catch(() => section.createEl("pre", {text: legacy.body}));
  }
  openModal(modal);
}

export function renderConflicts(el: HTMLElement, app: App, runtime: Runtime,
  report: Report, openModal: OpenModal): void {
  if (!runtime.settings.sync || !runtime.collections.conflicts.size) return;
  const container = el.createDiv({cls: "bangumi-conflicts"});
  container.createEl("h3", {text: "待处理的同步差异"});
  const conflicts = [...runtime.collections.conflicts.values()];
  for (const conflict of conflicts.slice(0, 20)) {
    renderConflict(container, app, runtime, conflict, report, openModal);
  }
  if (conflicts.length > 20) container.createEl("p", {text: "另有 " + (conflicts.length - 20) + " 项待处理。"});
}

function renderConflict(el: HTMLElement, app: App, runtime: Runtime, conflict: Conflict,
  report: Report, openModal: OpenModal): void {
  const field = conflict.field === "status" ? "观看状态" : "已看集数";
  const line = el.createDiv({cls: "bangumi-conflict"});
  const title = runtime.catalog.find(conflict.id)?.title ?? "Bangumi " + conflict.id;
  line.createEl("strong", {text: title + " · " + field});
  line.createEl("p", {text: "笔记 " + conflict.local + " / Bangumi " + conflict.remote + (conflict.reason ? " · " + conflict.reason : "")});
  const buttons = line.createDiv({cls: "bangumi-toolbar"});
  const local = buttons.createEl("button", {text: "提交笔记值"});
  local.disabled = runtime.busy || conflict.local === "无";
  local.addEventListener("click", () => report(runtime.run(async () => {
    if (conflict.field === "watched_eps") {
      const preview = await runtime.collections.previewDecrease(conflict.id);
      if (preview.ids.length) {
        const modal = new Modal(app).setTitle("确认降低已看集数");
        modal.contentEl.createEl("p", {text: "将撤销 Bangumi 的第 " + preview.positions.join("、") + " 集「看过」状态。"});
        new Setting(modal.contentEl).addButton(button => button.setButtonText("确认撤销").setWarning().onClick(() => {
          modal.close();
          report(runtime.run(() => runtime.collections.resolve(conflict, "local", preview.ids)));
        }));
        openModal(modal);
        return;
      }
    }
    return runtime.collections.resolve(conflict, "local");
  })));
  const remote = buttons.createEl("button", {text: "采用 Bangumi 值"});
  remote.disabled = runtime.busy || conflict.remote === "无";
  remote.addEventListener("click", () => report(runtime.run(() => runtime.collections.resolve(conflict, "remote"))));
}
