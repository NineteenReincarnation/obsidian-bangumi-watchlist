import { ItemView, Notice, Plugin, PluginSettingTab, type WorkspaceLeaf } from "obsidian";
import type { Settings } from "./settings/schema";
import type { Runtime } from "./runtime";

const viewType = "bangumi-watchlist-panel";

export default class BangumiPlugin extends Plugin {
  private settingsPromise?: Promise<Settings>;
  private runtimePromise?: Promise<Runtime>;
  private runtimeInstance?: Runtime;
  private unloaded = false;

  onload(): void {
    this.registerView(viewType, leaf => new BangumiView(leaf, this));
    this.addRibbonIcon("clapperboard", "打开 Bangumi 番剧面板", () => void this.report(this.openPanel()));
    this.addCommand({id: "open-panel", name: "打开番剧面板", callback: () => void this.report(this.openPanel())});
    this.addCommand({id: "sync-collections", name: "同步收藏", callback: () => void this.report(this.sync())});
    this.addCommand({id: "refresh-airing", name: "刷新放送", callback: () => void this.report(this.refresh())});
    this.addCommand({id: "search-anime", name: "搜索动画", callback: () => void this.report(this.search())});
    this.addSettingTab(new SettingsEntry(this));
  }

  onunload(): void {
    this.unloaded = true;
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
    if (this.runtimeInstance) this.removeChild(this.runtimeInstance);
    this.runtimePromise = undefined;
    this.runtimeInstance = undefined;
    for (const leaf of this.app.workspace.getLeavesOfType(viewType)) {
      if (leaf.view instanceof BangumiView && leaf.view.opened) void this.report(leaf.view.rebuild());
    }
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
    return runtime.run(() => runtime.collections.sync());
  }

  async refresh(): Promise<string> {
    const settings = await this.settings();
    if (!settings.airing && !settings.calendar) throw new Error("放送功能已在设置中关闭。");
    const runtime = await this.runtime();
    return runtime.run(() => runtime.airing.refresh());
  }

  async search(): Promise<void> {
    const [runtime, {SearchModal}] = await Promise.all([this.runtime(), import("./views/searchModal")]);
    if (this.unloaded) return;
    await runtime.index.ready();
    if (this.unloaded) return;
    const modal = new SearchModal(this.app, runtime);
    this.addChild(modal.lifecycle);
    modal.lifecycle.register(() => modal.close());
    modal.onClosed = () => this.removeChild(modal.lifecycle);
    modal.open();
  }

  private async openPanel(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(viewType).at(0);
    if (existing) {
      await this.app.workspace.revealLeaf(existing);
      return;
    }
    const leaf = this.app.workspace.getRightLeaf(false) ?? this.app.workspace.getLeaf(true);
    await leaf.setViewState({type: viewType, active: true});
    await this.app.workspace.revealLeaf(leaf);
  }
}

class BangumiView extends ItemView {
  opened = false;
  private generation = 0;
  private dispose?: () => void;

  constructor(leaf: WorkspaceLeaf, private readonly plugin: BangumiPlugin) { super(leaf); }
  getViewType(): string { return viewType; }
  getDisplayText(): string { return "Bangumi 番剧"; }
  getIcon(): string { return "clapperboard"; }

  protected async onOpen(): Promise<void> {
    this.opened = true;
    await this.plugin.report(this.rebuild());
  }

  protected async onClose(): Promise<void> {
    this.opened = false;
    this.generation++;
    this.dispose?.();
    this.dispose = undefined;
    this.contentEl.empty();
  }

  async rebuild(): Promise<void> {
    const generation = ++this.generation;
    this.dispose?.();
    this.dispose = undefined;
    this.contentEl.empty();
    const [runtime, {mountPanel}] = await Promise.all([this.plugin.runtime(), import("./views/panel")]);
    if (!this.opened || generation !== this.generation) return;
    this.dispose = mountPanel(this.contentEl, this.app, runtime, this.plugin);
  }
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
