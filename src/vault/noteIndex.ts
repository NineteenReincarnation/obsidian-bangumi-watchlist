import { Component, TFile, TFolder, type App, type CachedMetadata } from "obsidian";
import { count, statuses, weekdayValue, websiteImage, type Anime, type Status } from "../domain/anime";
import { watchedDate } from "../domain/watchedDate";
import type { Settings } from "../settings/schema";

export interface Note {file: TFile; anime: Anime}
export type Properties = Record<string, unknown>;

export function readAnime(raw: Properties, filename: string, fields: Settings["fields"]): Anime | undefined {
  const id = count(raw[fields.bgm_id]);
  if (!id) return;
  const status = raw[fields.status] as Status;
  const title = raw[fields.title];
  return {
    bgm_id: id,
    title: typeof title === "string" && title.trim() ? title.trim() : filename,
    status: statuses.includes(status) ? status : undefined,
    cover: websiteImage(raw[fields.cover]),
    watched_eps: count(raw[fields.watched_eps]),
    total_eps: count(raw[fields.total_eps]),
    aired_eps: count(raw[fields.aired_eps]),
    air_weekday: weekdayValue(raw[fields.air_weekday]),
    rating: count(raw[fields.rating]),
    watched_date: watchedDate(raw[fields.watched_date]),
  };
}

export class NoteIndex extends Component {
  private readonly paths = new Map<string, Note>();
  private readonly ids = new Map<number, Set<string>>();
  private readonly unknown = new Map<string, TFile>();
  private readonly listeners = new Set<() => void>();
  private closed = false;
  private started?: Promise<void>;

  constructor(private readonly app: App, private readonly settings: Settings) { super(); }

  inFolder(path: string): boolean { return path.startsWith(this.settings.folder + "/"); }

  onload(): void {
    this.registerEvent(this.app.metadataCache.on("changed", (file, _data, cache) => this.cached(file, cache)));
    this.registerEvent(this.app.vault.on("delete", file => {
      if (file instanceof TFolder) this.removeTree(file.path);
      else this.removed(file.path);
    }));
    this.registerEvent(this.app.vault.on("rename", (file, previous) => {
      this.removed(previous);
      if (file instanceof TFile) this.cached(file);
      if (file instanceof TFolder && (this.inFolder(file.path + "/") || this.inFolder(previous + "/") ||
          this.settings.folder.startsWith(previous + "/") || this.settings.folder.startsWith(file.path + "/"))) {
        this.removeTree(previous);
        void this.scan().then(() => this.notify());
      }
    }));
    this.registerEvent(this.app.metadataCache.on("resolved", () => {
      for (const file of this.unknown.values()) this.cached(file);
    }));
  }

  onunload(): void {
    this.closed = true;
    this.paths.clear();
    this.ids.clear();
    this.unknown.clear();
    this.listeners.clear();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void { for (const listener of this.listeners) listener(); }

  private removeTree(folder: string): void {
    const prefix = folder + "/";
    let changed = false;
    for (const path of this.paths.keys()) {
      if (!path.startsWith(prefix)) continue;
      this.removed(path, false);
      changed = true;
    }
    for (const path of this.unknown.keys()) if (path.startsWith(prefix)) this.unknown.delete(path);
    if (changed) this.notify();
  }

  private removed(path: string, notify = true): void {
    this.unknown.delete(path);
    const old = this.paths.get(path);
    if (!old) return;
    this.paths.delete(path);
    const id = old.anime.bgm_id;
    const locations = this.ids.get(id);
    locations?.delete(path);
    if (locations?.size === 0) this.ids.delete(id);
    if (notify) this.notify();
  }

  update(file: TFile, anime: Anime | undefined, notify = true): void {
    if (this.closed) return;
    const old = this.paths.get(file.path);
    if (old && anime && JSON.stringify(old.anime) === JSON.stringify(anime)) return;
    this.removed(file.path, false);
    if (anime && this.inFolder(file.path)) {
      this.paths.set(file.path, {file, anime});
      const locations = this.ids.get(anime.bgm_id) ?? new Set();
      locations.add(file.path);
      this.ids.set(anime.bgm_id, locations);
    }
    if (notify && (old || anime)) this.notify();
  }

  private cached(file: TFile, cache = this.app.metadataCache.getFileCache(file), notify = true): void {
    if (this.closed || file.extension !== "md" || !this.inFolder(file.path)) return;
    if (!cache) {
      this.unknown.set(file.path, file);
      return;
    }
    this.unknown.delete(file.path);
    this.update(file, readAnime(cache.frontmatter ?? {}, file.basename, this.settings.fields), notify);
  }

  private async scan(): Promise<void> {
    const root = this.app.vault.getAbstractFileByPath(this.settings.folder);
    if (!(root instanceof TFolder)) return;
    const pending = [...root.children];
    let visited = 0;
    while (pending.length && !this.closed) {
      const file = pending.pop();
      if (file instanceof TFolder) for (const child of file.children) pending.push(child);
      if (file instanceof TFile) this.cached(file, undefined, false);
      if (++visited % 200 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
  }

  ready(): Promise<void> { return this.started ??= this.scan(); }

  async forWrite(): Promise<void> {
    await this.ready();
    // Resolve known files again before any create using a possibly lagging cache.
    for (const file of this.unknown.values()) this.cached(file);
    if (this.unknown.size) throw new Error("Obsidian 仍在建立番剧目录的索引，请稍后重试。");
  }

  all(): Note[] { return [...this.paths.values()]; }
  pathsFor(id: number): string[] { return [...(this.ids.get(id) ?? [])]; }
  find(id: number): Note | undefined {
    const [path, duplicate] = this.pathsFor(id);
    if (duplicate) throw new Error("条目 " + id + " 有重复笔记：" + this.pathsFor(id).join("、"));
    return path ? this.paths.get(path) : undefined;
  }
}
