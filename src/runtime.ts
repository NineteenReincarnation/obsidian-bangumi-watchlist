import { Component, type App } from "obsidian";
import { Bangumi } from "./api/bangumi";
import { MetadataStore } from "./cache/metadataCache";
import type { Settings } from "./settings/schema";
import { Catalog } from "./vault/catalog";
import { CollectionSync } from "./sync/collectionSync";
import { AiringSync } from "./sync/airingSync";

export class Runtime extends Component {
  readonly catalog: Catalog;
  readonly collections: CollectionSync;
  readonly airing: AiringSync;
  readonly api: Bangumi;
  private closed = false;
  private running = false;
  private coverAccess = false;
  private readonly changed = new Set<() => void>();

  constructor(app: App, readonly settings: Settings) {
    super();
    const state = new MetadataStore(app);
    const active = () => !this.closed;
    this.api = new Bangumi(settings.secret ? app.secretStorage.getSecret(settings.secret) ?? "" : "", active);
    this.catalog = this.addChild(new Catalog(app, settings));
    this.collections = new CollectionSync(this.api, state, this.catalog, settings.secret, active);
    this.airing = new AiringSync(this.api, state, settings, this.catalog, active);
  }

  get busy(): boolean { return this.running; }
  get showCovers(): boolean { return this.coverAccess; }

  enableCovers(): void {
    if (this.coverAccess) return;
    this.coverAccess = true;
    this.notify();
  }

  subscribe(listener: () => void): () => void {
    this.changed.add(listener);
    return () => this.changed.delete(listener);
  }

  private notify(): void { for (const listener of this.changed) listener(); }

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.closed) throw new Error("操作已结束。");
    if (this.running) throw new Error("另一项番剧操作正在运行。");
    this.running = true;
    this.notify();
    try { return await task(); }
    finally {
      this.running = false;
      if (!this.closed) this.notify();
    }
  }

  onunload(): void {
    this.closed = true;
    this.api.close();
    this.changed.clear();
  }
}
