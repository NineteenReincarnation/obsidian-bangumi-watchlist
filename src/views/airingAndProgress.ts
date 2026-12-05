import { Modal, Setting, type App, type TFile } from "obsidian";
import { statuses, weekdays, type Anime, type Status } from "../domain/anime";
import { dateKey, matchesDate } from "../domain/watchedDate";
import type { Runtime } from "../runtime";
import type { Note } from "../vault/noteIndex";
import type { Conflict } from "../sync/collectionSync";

interface Filters {status: string; updates: boolean; weekday: string; date: string; missingDate: boolean; sort: string; page: number}
export type Report = (task: Promise<unknown>) => void;
export const pageSize = 40;
export const initialFilters: Filters = {status: "", updates: false, weekday: "", date: "", missingDate: false, sort: "updates", page: 0};

export function backlog(anime: Anime): number {
  return anime.aired_eps === undefined || anime.watched_eps === undefined ? 0 : Math.max(0, anime.aired_eps - anime.watched_eps);
}

export function progressLabel(anime: Anime, runtime: Runtime): string {
  if (!runtime.settings.airing) return "";
  if (anime.aired_eps === undefined) return "播出进度待更新";
  const info = runtime.airing.progress(anime.bgm_id);
  const lag = backlog(anime);
  const updated = lag > 0 ? "落后 " + lag + " 集" :
    anime.watched_eps === undefined || info.incomplete || info.stale ? "播出数据待确认" : "已追平";
  return updated + (info.todayScheduled ? " · 今日排播" : "") + (info.stale ? " · 缓存" : "");
}

export function openNote(app: App, file: TFile): Promise<void> {
  return app.workspace.getLeaf(false).openFile(file);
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
  select(el, "观看状态", [["", "全部状态"], ...statuses.map((status): [string, string] => [status, status])],
    filters.status, value => update("status", value));
  select(el, "放送日", [["", "全部放送日"], ...weekdays.map((day, i): [string, string] => [String(i + 1), day])],
    filters.weekday, value => update("weekday", value));
  const date = el.createEl("input", {type: "search", placeholder: "观看年月或备注", attr: {"aria-label": "观看时间"}});
  date.value = filters.date;
  date.addEventListener("input", () => update("date", date.value.trim()));
  checkbox(el, "未填写时间", filters.missingDate, value => update("missingDate", value));
  if (runtime.settings.airing) checkbox(el, "有未看更新", filters.updates, value => update("updates", value));
  select(el, "排序", [
    ...(runtime.settings.airing ? [["updates", "按落后集数"] as [string, string]] : []),
    ["title", "按标题"], ["day", "按放送日"], ["date", "按观看时间"],
  ], runtime.settings.airing || filters.sort !== "updates" ? filters.sort : "title", value => update("sort", value));
}

export function renderLibrary(el: HTMLElement, app: App, runtime: Runtime, filters: Filters, redraw: () => void,
  report: Report, openModal: (modal: Modal) => void): void {
  const all = runtime.index.all();
  const shown = all.filter(({anime}) =>
    (!filters.status || anime.status === filters.status)
    && (!filters.updates || !runtime.settings.airing || backlog(anime) > 0)
    && (!filters.weekday || anime.air_weekday === Number(filters.weekday))
    && matchesDate(anime.watched_date ?? "", filters.date, filters.missingDate));
  shown.sort((a, b) => {
    const lhs = a.anime;
    const rhs = b.anime;
    let order = 0;
    if (filters.sort === "updates" && runtime.settings.airing) order = backlog(rhs) - backlog(lhs);
    if (filters.sort === "day") order = (lhs.air_weekday ?? 8) - (rhs.air_weekday ?? 8);
    if (filters.sort === "date") order = dateKey(rhs.watched_date ?? "").localeCompare(dateKey(lhs.watched_date ?? "")) ||
      Number(!!rhs.watched_date) - Number(!!lhs.watched_date) ||
      (lhs.watched_date ?? "").localeCompare(rhs.watched_date ?? "");
    return order || lhs.title.localeCompare(rhs.title, "zh") || a.file.path.localeCompare(b.file.path);
  });
  if (!shown.length) {
    el.createEl("p", {cls: "bangumi-muted", text: all.length ? "没有符合筛选条件的笔记。" : "还没有番剧笔记。可搜索添加或同步 Bangumi 收藏。"});
    return;
  }
  const lastPage = Math.ceil(shown.length / pageSize) - 1;
  filters.page = Math.min(filters.page, lastPage);
  const list = el.createDiv({cls: "bangumi-list"});
  for (const note of shown.slice(filters.page * pageSize, (filters.page + 1) * pageSize)) {
    renderNote(list, app, runtime, note, report, openModal);
  }
  if (lastPage > 0) {
    const controls = el.createDiv({cls: "bangumi-toolbar bangumi-pagination"});
    const back = controls.createEl("button", {text: "上一页"});
    back.disabled = filters.page === 0;
    back.addEventListener("click", () => { filters.page--; redraw(); });
    controls.createSpan({text: (filters.page + 1) + " / " + (lastPage + 1) + " 页"});
    const next = controls.createEl("button", {text: "下一页"});
    next.disabled = filters.page === lastPage;
    next.addEventListener("click", () => { filters.page++; redraw(); });
  }
}

function renderNote(el: HTMLElement, app: App, runtime: Runtime, note: Note,
  report: Report, openModal: (modal: Modal) => void): void {
  const {anime, file} = note;
  const id = anime.bgm_id;
  const duplicate = runtime.index.pathsFor(id).length > 1;
  const row = el.createDiv({cls: "bangumi-row"});
  const first = row.createDiv({cls: "bangumi-row-main"});
  const name = first.createEl("button", {cls: "bangumi-title", text: anime.title});
  name.addEventListener("click", () => report(openNote(app, file)));
  const summary = first.createDiv({cls: "bangumi-meta"});
  summary.createSpan({text: (anime.watched_eps ?? "—") + " / " + (anime.total_eps || "—") + " 集"});
  const label = progressLabel(anime, runtime);
  if (label) summary.createSpan({cls: backlog(anime) > 0 ? "bangumi-update" : "", text: label});
  if (anime.air_weekday) summary.createSpan({text: weekdays[anime.air_weekday - 1]});
  if (duplicate) summary.createSpan({cls: "bangumi-update", text: "重复条目 ID"});
  if (runtime.settings.sync && runtime.collections.pending(id)) summary.createSpan({text: "待同步"});
  const actions = row.createDiv({cls: "bangumi-row-actions"});
  const status = select(actions, anime.title + " 观看状态", [
    ...(!anime.status ? [["", "选择状态"] as [string, string]] : []),
    ...statuses.map((value): [string, string] => [value, value]),
  ], anime.status ?? "", value => {
    if (value) report(runtime.run(() => runtime.collections.edit(id, {status: value as Status}, runtime.settings.sync)));
  });
  status.disabled = duplicate || runtime.busy;
  const date = actions.createEl("button", {text: anime.watched_date || "观看时间", attr: {"aria-label": "编辑 " + anime.title + " 的观看时间"}});
  date.disabled = duplicate || runtime.busy;
  date.addEventListener("click", () => {
    const modal = new Modal(app).setTitle("观看时间");
    let pending = anime.watched_date ?? "";
    new Setting(modal.contentEl).setName(anime.title).setDesc("可填写日期、年月或自定义文本，留空可清除。")
      .addText(input => input.setValue(pending).setPlaceholder("YYYY-MM-DD").onChange(value => { pending = value; }));
    new Setting(modal.contentEl).addButton(button => button.setButtonText("保存时间").setCta().onClick(() => {
      modal.close();
      report(runtime.run(() => runtime.notes.editWatchedDate(id, pending.trim())));
    }));
    openModal(modal);
  });
  const plus = actions.createEl("button", {text: "+1", cls: "bangumi-plus", attr: {"aria-label": anime.title + " 已看加一集"}});
  plus.disabled = duplicate || runtime.busy || !!anime.total_eps && (anime.watched_eps ?? 0) >= anime.total_eps;
  plus.addEventListener("click", () => report(runtime.run(async () => {
    const current = runtime.index.find(id)?.anime.watched_eps ?? 0;
    return runtime.collections.edit(id, {watched_eps: current + 1}, runtime.settings.sync);
  })));
}

export function renderConflicts(el: HTMLElement, app: App, runtime: Runtime,
  report: Report, openModal: (modal: Modal) => void): void {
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
  report: Report, openModal: (modal: Modal) => void): void {
  const field = conflict.field === "status" ? "观看状态" : "已看集数";
  const line = el.createDiv({cls: "bangumi-conflict"});
  let title = "Bangumi " + conflict.id;
  try { title = runtime.index.find(conflict.id)?.anime.title ?? title; } catch { /* A duplicate ID is visible in the list. */ }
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
