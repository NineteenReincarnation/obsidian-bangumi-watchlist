import { ItemView, MarkdownRenderChild, Notice, Plugin, PluginSettingTab, type WorkspaceLeaf } from "obsidian";
import type { Settings } from "./settings/schema";
import type { Runtime } from "./runtime";

const legacyViewType = "bangumi-watchlist-panel";
const dashboardLanguage = "bangumi-watchlist";
const dataLanguage = "bangumi-watchlist-data";

export default class BangumiPlugin extends Plugin {
  private settingsPromise?: Promise<Settings>;
  private runtimePromise?: Promise<Runtime>;
  private runtimeInstance?: Runtime;
  private readonly dashboards = new Set<DashboardChild>();
  private unloaded = false;

  onload(): void {
    this.registerView(legacyViewType, leaf => new LegacyView(leaf, this));
    this.registerMarkdownCodeBlockProcessor(dashboardLanguage, (_source, el, context) => {
      context.addChild(new DashboardChild(el, this, context.sourcePath));
    });
    this.registerMarkdownCodeBlockProcessor(dataLanguage, (_source, el) => {
      el.addClass("bangumi-data-block");
      el.setAttribute("aria-hidden", "true");
    });
    this.addRibbonIcon("clapperboard", "打开番剧清单", () => void this.report(this.openCatalog()));
    this.addCommand({id: "open-panel", name: "打开番剧清单", callback: () => void this.report(this.openCatalog())});
    this.addCommand({id: "sync-collections", name: "同步收藏", callback: () => void this.report(this.sync())});
    this.addCommand({id: "refresh-airing", name: "刷新放送", callback: () => void this.report(this.refresh())});
    this.addCommand({id: "search-anime", name: "搜索动画", callback: () => void this.report(this.search())});
    this.addCommand({id: "import-legacy", name: "导入旧番剧笔记", callback: () => void this.report(this.importLegacy())});
    this.addSettingTab(new SettingsEntry(this));
  }

  onunload(): void {
    this.unloaded = true;
    for (const dashboard of this.dashboards) dashboard.release();
    this.dashboards.clear();
    this.runtimePromise = undefined;
    this.runtimeInstance = undefined;
  }

  async report(task: Promise<unknown>): Promise<void> {
    try {
      const result = await task;
      if (!this.unloaded && typeof result === "string") new Notice(result);
    } catch (error) {
      if (!this.unloaded) new Notice(error instanceof Error ? error.message : String(error), 7500);
    }
  }

  settings(): Promise<Settings> {
    return this.settingsPromise ??= (async () => {
      const {defaults, validateSettings} = await import("./settings/schema");
      const stored = (await this.loadData() ?? {}) as Partial<Settings>;
      const value = {...defaults, ...stored, fields: {...defaults.fields, ...stored.fields}};
      try { validateSettings(value); }
      catch {
        new Notice("Bangumi 插件设置无效，当前使用默认设置。原设置仍保存在插件的 data.json。");
        return defaults;
      }
      return value;
    })().catch(error => {
      this.settingsPromise = undefined;
      throw error;
    });
  }

  async applySettings(value: Settings): Promise<void> {
    if (this.runtimeInstance?.busy) throw new Error("请等当前番剧操作完成后，再保存设置。");
    if (this.runtimePromise) await this.runtimePromise;
    const {validateSettings} = await import("./settings/schema");
    value = {...value, fields: {...value.fields}};
    validateSettings(value);
    await this.saveData(value);
    if (this.unloaded) return;
    this.settingsPromise = Promise.resolve(value);
    const current = this.runtimeInstance;
    const showCovers = current?.showCovers;
    if (current) this.removeChild(current);
    this.runtimePromise = undefined;
    this.runtimeInstance = undefined;
    if (current) {
      const runtime = await this.runtime();
      runtime.dashboard = current.dashboard;
      if (showCovers) runtime.enableCovers();
    }
    for (const dashboard of this.dashboards) void this.report(dashboard.rebuild());
  }

  runtime(): Promise<Runtime> {
    return this.runtimePromise ??= (async () => {
      const [{Runtime}, settings] = await Promise.all([import("./runtime"), this.settings()]);
      if (this.unloaded) throw new Error("操作已结束。");
      const runtime = this.addChild(new Runtime(this.app, settings));
      this.runtimeInstance = runtime;
      return runtime;
    })().catch(error => {
      this.runtimePromise = undefined;
      throw error;
    });
  }

  async sync(): Promise<string> {
    if (!(await this.settings()).sync) throw new Error("账号同步已在设置中关闭。");
    const runtime = await this.runtime();
    runtime.enableCovers();
    const result = await runtime.run(() => runtime.catalog.batch(() => runtime.collections.sync()));
    void runtime.refreshAiring();
    return result;
  }

  async refresh(): Promise<string> {
    const settings = await this.settings();
    if (!settings.airing && !settings.calendar) throw new Error("放送功能已在设置中关闭。");
    const runtime = await this.runtime();
    runtime.enableCovers();
    return runtime.refreshAiring(true);
  }

  async importLegacy(): Promise<string> {
    const runtime = await this.runtime();
    return runtime.run(() => runtime.catalog.importLegacy());
  }

  async search(): Promise<void> {
    const [runtime, {SearchModal}] = await Promise.all([this.runtime(), import("./views/searchModal")]);
    if (this.unloaded) return;
    await runtime.catalog.ready();
    if (this.unloaded) return;
    runtime.enableCovers();
    const modal = new SearchModal(this.app, runtime);
    this.addChild(modal.lifecycle);
    modal.lifecycle.register(() => modal.close());
    modal.onClosed = () => this.removeChild(modal.lifecycle);
    modal.open();
  }

  async openCatalog(): Promise<void> {
    const runtime = await this.runtime();
    const file = await runtime.catalog.ready();
    if (this.unloaded) return;
    runtime.enableCovers();
    const existing = this.app.workspace.getLeavesOfType("markdown").find(leaf => leaf.getViewState().state?.file === file.path);
    const leaf = existing ?? this.app.workspace.getLeaf("tab");
    if (!existing) await leaf.openFile(file, {state: {mode: "preview"}});
    await this.app.workspace.revealLeaf(leaf);
    this.app.workspace.setActiveLeaf(leaf, {focus: true});
    this.app.workspace.detachLeavesOfType(legacyViewType);
  }

  watchDashboard(child: DashboardChild): void { this.dashboards.add(child); }
  unwatchDashboard(child: DashboardChild): void { this.dashboards.delete(child); }
}

class DashboardChild extends MarkdownRenderChild {
  private generation = 0;
  private dispose?: () => void;

  constructor(el: HTMLElement, private readonly host: BangumiPlugin, private readonly path: string) { super(el); }

  onload(): void {
    this.host.watchDashboard(this);
    void this.host.report(this.rebuild());
  }

  onunload(): void {
    this.release();
    this.host.unwatchDashboard(this);
  }

  release(): void {
    this.generation++;
    this.dispose?.();
    this.dispose = undefined;
  }

  async rebuild(): Promise<void> {
    this.release();
    const generation = this.generation;
    const [runtime, {mountPanel}] = await Promise.all([this.host.runtime(), import("./views/panel")]);
    if (generation !== this.generation) return;
    this.containerEl.empty();
    if (this.path !== runtime.catalog.path) {
      const link = this.containerEl.createEl("button", {text: "打开主番剧清单"});
      link.addEventListener("click", () => void this.host.report(this.host.openCatalog()));
      return;
    }
    this.dispose = mountPanel(this.containerEl, this.host.app, runtime, this.host);
  }
}

class LegacyView extends ItemView {
  constructor(leaf: WorkspaceLeaf, private readonly plugin: BangumiPlugin) { super(leaf); }
  getViewType(): string { return legacyViewType; }
  getDisplayText(): string { return "Bangumi 番剧清单"; }
  getIcon(): string { return "clapperboard"; }

  protected async onOpen(): Promise<void> {
    const button = this.contentEl.createEl("button", {text: "打开番剧清单"});
    this.registerDomEvent(button, "click", () => void this.plugin.report(this.plugin.openCatalog()));
  }

  protected async onClose(): Promise<void> { this.contentEl.empty(); }
}

class SettingsEntry extends PluginSettingTab {
  private token = 0;
  constructor(private readonly host: BangumiPlugin) { super(host.app, host); }

  display(): void {
    const token = ++this.token;
    this.containerEl.empty();
    void this.host.report((async () => {
      const [{renderSettings}, settings] = await Promise.all([import("./settings/tab"), this.host.settings()]);
      if (token === this.token) renderSettings(this.containerEl, this.app, settings, this.host);
    })());
  }

  hide(): void { this.token++; }
}
