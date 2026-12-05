import { Component, getFrontMatterInfo, parseYaml, TFile, TFolder, type App } from "obsidian";
import { remoteKeys, type Anime, type SyncValues } from "../domain/anime";
import type { Settings } from "../settings/schema";
import { decodeCatalog, encodeCatalog, fromLegacy, mergeLegacy, newCatalog, type CatalogEntry } from "./catalogFormat";

interface Batch {
  base: Map<number, CatalogEntry>;
  changes: Map<number, CatalogEntry>;
  saved: Array<() => void>;
}

function equal(a: CatalogEntry | undefined, b: CatalogEntry | undefined): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

export class Catalog extends Component {
  readonly path: string;
  private rows = new Map<number, CatalogEntry>();
  private listeners = new Set<() => void>();
  private file?: TFile;
  private opening?: Promise<TFile>;
  private writing = false;
  private batchState?: Batch;
  private closed = false;
  private readError?: unknown;
  private readVersion = 0;

  constructor(private readonly app: App, private readonly settings: Settings) {
    super();
    this.path = settings.catalogPath || settings.folder + "/番剧清单.md";
  }

  onload(): void {
    this.registerEvent(this.app.vault.on("modify", file => {
      if (file === this.file && !this.writing) void this.reload();
    }));
    this.registerEvent(this.app.vault.on("delete", file => {
      if (file === this.file) this.invalidate("番剧清单已删除。");
    }));
    this.registerEvent(this.app.vault.on("rename", file => {
      if (file === this.file && file.path !== this.path) this.invalidate("番剧清单位置已改变，请在设置中更新路径。");
    }));
  }

  onunload(): void {
    this.closed = true;
    this.readVersion++;
    this.listeners.clear();
    this.rows.clear();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void { for (const listener of this.listeners) listener(); }
  error(): unknown { return this.readError; }

  private invalidate(message: string): void {
    this.readVersion++;
    this.readError = new Error(message);
    this.notify();
  }

  private checkActive(): void {
    if (this.closed) throw new Error("操作已结束。");
  }

  private async reload(): Promise<void> {
    const version = ++this.readVersion;
    const file = this.file;
    if (!file) return;
    try {
      const entries = decodeCatalog(await this.app.vault.read(file));
      if (version !== this.readVersion || this.closed) return;
      this.rows = entries;
      this.readError = undefined;
    } catch (error) {
      if (version !== this.readVersion || this.closed) return;
      this.readError = error;
    }
    this.notify();
  }

  ready(): Promise<TFile> {
    if (this.file) {
      return this.readError ? Promise.reject(this.readError) : Promise.resolve(this.file);
    }
    return this.opening ??= this.open().finally(() => { this.opening = undefined; });
  }

  private async open(): Promise<TFile> {
    const existing = this.app.vault.getAbstractFileByPath(this.path);
    if (existing instanceof TFile) {
      const content = await this.app.vault.read(existing);
      const rows = decodeCatalog(content);
      this.checkActive();
      this.rows = rows;
      return this.file = existing;
    }
    if (existing) throw new Error("番剧清单路径与目录重名。");
    const entries = new Map<number, CatalogEntry>();
    mergeLegacy(entries, await this.readLegacy());
    await this.ensureParent();
    this.checkActive();
    const created = await this.app.vault.create(this.path, newCatalog(entries.values()));
    this.checkActive();
    this.rows = entries;
    return this.file = created;
  }

  private async ensureParent(): Promise<void> {
    let path = "";
    for (const part of this.path.split("/").slice(0, -1)) {
      this.checkActive();
      path = path ? path + "/" + part : part;
      const item = this.app.vault.getAbstractFileByPath(path);
      if (!item) {
        try { await this.app.vault.createFolder(path); }
        catch (error) { if (!(this.app.vault.getAbstractFileByPath(path) instanceof TFolder)) throw error; }
      } else if (!(item instanceof TFolder)) {
        throw new Error("笔记目录与已有文件重名：" + path);
      }
    }
  }

  private async readLegacy(): Promise<CatalogEntry[]> {
    const folder = this.app.vault.getAbstractFileByPath(this.settings.folder);
    if (!(folder instanceof TFolder)) return [];
    const queue = [...folder.children];
    const result: CatalogEntry[] = [];
    const knownFields = new Set(Object.values(this.settings.fields));
    while (queue.length) {
      this.checkActive();
      const file = queue.pop();
      if (file instanceof TFolder) queue.push(...file.children);
      if (!(file instanceof TFile) || file.extension !== "md" || file.path === this.path) continue;
      const cached = this.app.metadataCache.getFileCache(file);
      if (cached && !cached.frontmatter?.[this.settings.fields.bgm_id]) continue;
      const content = await this.app.vault.cachedRead(file);
      const info = getFrontMatterInfo(content);
      if (!info.exists) continue;
      const raw = parseYaml(info.frontmatter) as Record<string, unknown> | null;
      if (!raw || typeof raw !== "object") continue;
      const entry = fromLegacy(raw, file.basename, this.settings.fields);
      if (!entry) continue;
      const properties = Object.fromEntries(Object.entries(raw).filter(([key]) => !knownFields.has(key)));
      entry.legacy = [{path: file.path, body: content.slice(info.contentStart), properties: Object.keys(properties).length ? properties : undefined}];
      result.push(entry);
    }
    return result;
  }

  async importLegacy(): Promise<string> {
    await this.ready();
    const entries = await this.readLegacy();
    const original = this.rows;
    const merged = new Map(original);
    const added = mergeLegacy(merged, entries);
    const changes = new Map([...merged].filter(([id, row]) => row !== original.get(id)));
    await this.save(original, changes);
    return "已从旧笔记补录 " + added + " 部番剧。";
  }

  all(): CatalogEntry[] { return [...this.rows.values()]; }
  find(id: number): CatalogEntry | undefined {
    return this.batchState ? this.batchState.changes.get(id) ?? this.batchState.base.get(id) : this.rows.get(id);
  }

  async upsert(anime: Anime): Promise<void> {
    await this.ready();
    if (!this.find(anime.bgm_id)) await this.change(anime);
  }

  async editWatchedDate(id: number, value: string): Promise<string> {
    await this.ready();
    const current = this.find(id);
    if (!current) throw new Error("找不到此番剧。");
    await this.change({...current, watched_date: value});
    return "已保存观看时间。";
  }

  async patch(id: number, values: Partial<Anime>, expected?: SyncValues): Promise<void> {
    await this.ready();
    const current = this.find(id);
    if (!current) throw new Error("找不到条目 " + id + "。");
    if (expected && (expected.status !== current.status || expected.watched_eps !== current.watched_eps)) {
      throw new Error("番剧的观看状态或进度已改变，请重新操作。");
    }
    const patch = Object.fromEntries(remoteKeys.flatMap(key => values[key] === undefined ? [] : [[key, values[key]]]));
    await this.change({...current, ...patch});
  }

  private async change(entry: CatalogEntry): Promise<void> {
    if (equal(this.find(entry.bgm_id), entry)) return;
    if (this.batchState) {
      this.batchState.changes.set(entry.bgm_id, entry);
    } else {
      await this.save(this.rows, new Map([[entry.bgm_id, entry]]));
    }
  }

  async batch<T>(work: () => Promise<T>): Promise<T> {
    await this.ready();
    if (this.batchState) throw new Error("另一项清单写入正在进行。");
    const batch: Batch = {base: this.rows, changes: new Map(), saved: []};
    this.batchState = batch;
    let result: {value: T} | {error: unknown};
    try { result = {value: await work()}; }
    catch (error) { result = {error}; }
    finally { this.batchState = undefined; }
    this.checkActive();
    await this.save(batch.base, batch.changes);
    for (const done of batch.saved) done();
    if ("error" in result) throw result.error;
    return result.value;
  }

  afterSave(callback: () => void): void {
    if (this.batchState) this.batchState.saved.push(callback);
    else callback();
  }

  private async save(base: Map<number, CatalogEntry>, changes: Map<number, CatalogEntry>): Promise<void> {
    if (!changes.size) return;
    const file = await this.ready();
    this.checkActive();
    this.readVersion++;
    this.writing = true;
    try {
      const content = await this.app.vault.process(file, text => {
        this.checkActive();
        if (file.path !== this.path) throw new Error("番剧清单位置已改变。");
        const latest = decodeCatalog(text);
        for (const [id, entry] of changes) {
          if (!equal(base.get(id), latest.get(id))) throw new Error("清单中的条目 " + id + " 已改变，请重试。");
          latest.set(id, entry);
        }
        return encodeCatalog(text, latest.values());
      });
      if (!this.closed) this.rows = decodeCatalog(content);
    } catch (error) {
      if (!this.closed) await this.reload();
      throw error;
    } finally {
      this.writing = false;
      if (!this.closed) this.notify();
    }
  }
}
