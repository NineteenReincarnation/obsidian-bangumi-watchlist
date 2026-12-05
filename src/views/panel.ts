import { setIcon, type App, type Modal } from "obsidian";
import type BangumiPlugin from "../main";
import type { Runtime } from "../runtime";
import { backlog, initialFilters, mountFilters, renderConflicts, renderLibrary, type Filters } from "./airingAndProgress";

export interface DashboardState { filters: Filters; weekly: boolean }

export function mountPanel(el: HTMLElement, app: App, runtime: Runtime, plugin: BangumiPlugin): () => void {
  const panel = el.createDiv({cls: "bangumi-panel bangumi-dashboard"});
  const header = panel.createDiv({cls: "bangumi-header"});
  const overview = header.createDiv({cls: "bangumi-overview"});
  const icon = overview.createSpan({cls: "bangumi-brand", attr: {"aria-hidden": "true"}});
  setIcon(icon, "clapperboard");
  const overviewText = overview.createDiv();
  overviewText.createEl("h2", {text: "我的番剧"});
  const counts = overviewText.createDiv({cls: "bangumi-meta"});
  const toolbar = header.createDiv({cls: "bangumi-toolbar"});
  const search = toolbar.createEl("button", {text: "搜索添加", cls: "bangumi-primary"});
  search.addEventListener("click", () => void plugin.report(plugin.search()));
  const sync = runtime.settings.sync ? toolbar.createEl("button", {text: "同步收藏"}) : undefined;
  sync?.addEventListener("click", () => void plugin.report(plugin.sync()));
  const refresh = runtime.settings.airing || runtime.settings.calendar ? toolbar.createEl("button", {text: "刷新放送"}) : undefined;
  refresh?.addEventListener("click", () => void plugin.report(plugin.refresh()));
  const state = panel.createDiv({cls: "bangumi-muted bangumi-panel-status", attr: {role: "status"}});
  const navigation = panel.createDiv({cls: "bangumi-nav"});
  const library = navigation.createEl("button", {text: "清单", attr: {"aria-pressed": "true"}});
  const calendar = runtime.settings.calendar ? navigation.createEl("button", {text: "每周放送", attr: {"aria-pressed": "false"}}) : undefined;
  const dashboard = runtime.dashboard ??= {filters: {...initialFilters}, weekly: false};
  const filters = dashboard.filters;
  const filtersEl = panel.createDiv({cls: "bangumi-filters"});
  const content = panel.createDiv();
  const win = el.win;
  const modals = new Set<Modal>();
  let frame: number | undefined;
  let visibleObserver: IntersectionObserver | undefined;
  let ready = false;
  let closed = false;
  let loadError = "";
  const report = (task: Promise<unknown>) => void plugin.report(task);
  const openModal = (modal: Modal) => {
    if (closed) return;
    modals.add(modal);
    const cleanup = modal.onClose.bind(modal);
    modal.onClose = () => { modals.delete(modal); cleanup(); modal.contentEl.empty(); };
    modal.open();
  };
  const render = () => {
    frame = undefined;
    if (closed) return;
    content.empty();
    const err = runtime.catalog.error();
    search.disabled = runtime.busy || !!err;
    if (sync) sync.disabled = runtime.busy || !ready || !!err;
    if (refresh) refresh.disabled = runtime.airingBusy || !ready || !!err;
    const message = err instanceof Error ? err.message : err ? String(err) : loadError;
    state.setText(message || (runtime.busy ? "正在处理…" : !ready ? "正在读取清单…" :
      runtime.airingBusy ? "正在更新放送与播出进度…" : runtime.airingIssue));
    filtersEl.hidden = dashboard.weekly;
    library.setAttribute("aria-pressed", String(!dashboard.weekly));
    calendar?.setAttribute("aria-pressed", String(dashboard.weekly));
    if (!ready || message) return;
    const entries = runtime.catalog.all();
    const watching = entries.filter(anime => anime.status === "在看").length;
    const updates = runtime.settings.airing ? entries.filter(anime => backlog(anime) > 0).length : 0;
    counts.setText(entries.length + " 部收藏 · " + watching + " 部在看" + (updates ? " · " + updates + " 部待补" : ""));
    if (dashboard.weekly) {
      void import("./weeklyCalendar").then(({renderCalendar}) => {
        if (!closed && dashboard.weekly && !content.childElementCount) renderCalendar(content, app, runtime, report, openModal);
      }).catch(error => {
        if (!closed && dashboard.weekly) content.createEl("p", {text: String(error)});
      });
    } else {
      renderConflicts(content, app, runtime, report, openModal);
      renderLibrary(content, app, runtime, entries, filters, schedule, report, openModal);
    }
  };
  const schedule = () => { frame ??= win.requestAnimationFrame(render); };
  const updateAiring = () => {
    if (closed) return;
    runtime.enableCovers();
    void runtime.refreshAiring();
  };
  mountFilters(filtersEl, runtime, filters, () => {
    if (filters.updates) updateAiring();
    schedule();
  });
  library.addEventListener("click", () => { dashboard.weekly = false; schedule(); });
  calendar?.addEventListener("click", () => { dashboard.weekly = true; updateAiring(); schedule(); });
  app.workspace.onLayoutReady(() => {
    if (closed) return;
    const Observer = (win as typeof window).IntersectionObserver;
    if (typeof Observer !== "function") { updateAiring(); return; }
    const observer = new Observer(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      updateAiring();
    });
    visibleObserver = observer;
    observer.observe(panel);
  });
  const unsubscribe = [runtime.catalog.subscribe(() => {
    schedule();
    if (runtime.showCovers) void runtime.refreshAiring();
  }), runtime.subscribe(schedule)];
  void runtime.catalog.ready().then(() => {
    if (!closed) { ready = true; schedule(); }
  }).catch(error => {
    if (!closed) { loadError = String(error); schedule(); }
  });
  render();
  return () => {
    closed = true;
    if (frame !== undefined) win.cancelAnimationFrame(frame);
    visibleObserver?.disconnect();
    for (const modal of modals) modal.close();
    for (const dispose of unsubscribe) dispose();
    panel.remove();
  };
}
