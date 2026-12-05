import type { App, Modal } from "obsidian";
import type BangumiPlugin from "../main";
import type { Runtime } from "../runtime";
import { initialFilters, mountFilters, renderConflicts, renderLibrary } from "./airingAndProgress";

export function mountPanel(el: HTMLElement, app: App, runtime: Runtime, plugin: BangumiPlugin): () => void {
  const panel = el.createDiv({cls: "bangumi-panel"});
  const toolbar = panel.createDiv({cls: "bangumi-toolbar"});
  const search = toolbar.createEl("button", {text: "搜索添加"});
  search.addEventListener("click", () => void plugin.report(plugin.search()));
  const sync = runtime.settings.sync ? toolbar.createEl("button", {text: "同步收藏"}) : undefined;
  sync?.addEventListener("click", () => void plugin.report(plugin.sync()));
  const refresh = runtime.settings.airing || runtime.settings.calendar ? toolbar.createEl("button", {text: "刷新放送"}) : undefined;
  refresh?.addEventListener("click", () => void plugin.report(plugin.refresh()));
  const state = panel.createDiv({cls: "bangumi-muted", attr: {role: "status"}});
  const navigation = panel.createDiv({cls: "bangumi-toolbar"});
  const library = navigation.createEl("button", {text: "本地番剧", attr: {"aria-pressed": "true"}});
  const calendar = runtime.settings.calendar ? navigation.createEl("button", {text: "每周放送", attr: {"aria-pressed": "false"}}) : undefined;
  const filters = {...initialFilters};
  const filtersEl = panel.createDiv({cls: "bangumi-filters"});
  const content = panel.createDiv();
  const win = el.win;
  const modals = new Set<Modal>();
  let frame: number | undefined;
  let weekly = false;
  let ready = false;
  let closed = false;
  let loadError = "";
  const report = (task: Promise<unknown>) => void plugin.report(task);
  const openModal = (modal: Modal) => {
    if (closed) return;
    modals.add(modal);
    modal.onClose = () => { modals.delete(modal); modal.contentEl.empty(); };
    modal.open();
  };
  const render = () => {
    frame = undefined;
    if (closed) return;
    content.empty();
    search.disabled = runtime.busy;
    if (sync) sync.disabled = runtime.busy || !ready;
    if (refresh) refresh.disabled = runtime.busy || !ready;
    state.setText(loadError || (runtime.busy ? "正在处理…" : ready ? "" : "正在读取笔记…"));
    filtersEl.hidden = weekly;
    library.setAttribute("aria-pressed", String(!weekly));
    calendar?.setAttribute("aria-pressed", String(weekly));
    if (!ready) return;
    if (weekly) {
      void import("./weeklyCalendar").then(({renderCalendar}) => {
        if (!closed && weekly && !content.childElementCount) renderCalendar(content, app, runtime, report);
      }).catch(error => {
        if (!closed && weekly) content.createEl("p", {text: String(error)});
      });
    } else {
      renderConflicts(content, app, runtime, report, openModal);
      renderLibrary(content, app, runtime, filters, schedule, report, openModal);
    }
  };
  const schedule = () => { frame ??= win.requestAnimationFrame(render); };
  mountFilters(filtersEl, runtime, filters, schedule);
  library.addEventListener("click", () => { weekly = false; schedule(); });
  calendar?.addEventListener("click", () => { weekly = true; schedule(); });
  const unsubscribe = [runtime.index.subscribe(schedule), runtime.subscribe(schedule)];
  void runtime.index.ready().then(() => {
    if (!closed) { ready = true; schedule(); }
  }).catch(error => {
    if (!closed) { loadError = String(error); schedule(); }
  });
  render();
  return () => {
    closed = true;
    if (frame !== undefined) win.cancelAnimationFrame(frame);
    for (const modal of modals) modal.close();
    for (const dispose of unsubscribe) dispose();
    panel.remove();
  };
}
