import { Component, type App } from "obsidian";
import { Bangumi } from "./api/bangumi";
import { MetadataStore } from "./cache/metadataCache";
import type { Settings } from "./settings/schema";
import { Catalog } from "./vault/catalog";
import { CollectionSync } from "./sync/collectionSync";
import { AiringSync } from "./sync/airingSync";
import type { DashboardState } from "./views/panel";

export class Runtime extends Component {
  readonly catalog: Catalog;
  readonly collections: CollectionSync;
  readonly airing: AiringSync;
  readonly api: Bangumi;
  dashboard?: DashboardState;
  private closed = false;
  private operation?: Promise<unknown>;
  private airingRequest?: Promise<string>;
  private coverAccess = false;
  private lastAiringAttempt = 0;
  private lastAiringScope = "";
  private airingQueued = false;
  airingIssue = "";
  private readonly changed = new Set<() => void>();

  constructor(app: App, readonly settings: Settings) {
    super();
    const state = new MetadataStore(app);
    const active = () => !this.closed;
    this.api = new Bangumi(settings.secret ? app.secretStorage.getSecret(settings.secret) ?? "" : "", active);
    this.catalog = this.addChild(new Catalog(app, settings));
    this.collections = new CollectionSync(this.api, state, this.catalog, settings.secret, active);
    this.airing = new AiringSync(this.api, state, settings, active);
  }

  get busy(): boolean { return !!this.operation; }
  get airingBusy(): boolean { return !!this.airingRequest; }
  get showCovers(): boolean { return this.coverAccess; }

  enableCovers(): void {
    if (this.coverAccess || this.closed) return;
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
    if (this.operation) throw new Error("另一项番剧操作正在运行。");
    const pending = Promise.resolve().then(task);
    this.operation = pending;
    this.notify();
    try { return await pending; }
    finally {
      this.operation = undefined;
      if (!this.closed) this.notify();
    }
  }

  private airingScope(): string {
    return this.catalog.all().map(anime => anime.bgm_id + ":" + (anime.status ?? "") +
      (anime.status === "想看" && (anime.watched_eps ?? 0) > 0 ? "+" : "")).join(",");
  }

  refreshAiring(force = false): Promise<string> {
    if (this.closed || !this.settings.airing && !this.settings.calendar) return Promise.resolve("");
    const scope = this.airingScope();
    if (this.airingRequest) {
      if (scope !== this.lastAiringScope) this.airingQueued = true;
      return this.airingRequest;
    }
    if (!force && scope === this.lastAiringScope && Date.now() - this.lastAiringAttempt < 60_000) return Promise.resolve("");
    this.lastAiringAttempt = Date.now();
    this.airingIssue = "";
    this.airingRequest = this.updateAiring(force).catch(error => {
      if (!this.closed) this.airingIssue = error instanceof Error ? error.message : String(error);
      if (force) throw error;
      return "";
    }).finally(() => {
      this.airingRequest = undefined;
      const queued = this.airingQueued;
      this.airingQueued = false;
      if (!this.closed) {
        this.notify();
        if (queued && this.airingScope() !== this.lastAiringScope) void this.refreshAiring();
      }
    });
    this.notify();
    return this.airingRequest;
  }

  private async updateAiring(force: boolean): Promise<string> {
    await this.catalog.ready();
    this.lastAiringScope = this.airingScope();
    const result = await this.airing.refresh(this.catalog.all(), force);
    if (!this.closed && result.patches.size) {
      while (this.operation) {
        try { await this.operation; }
        catch { /* A foreground error is handled by its caller. */ }
      }
      if (!this.closed) await this.run(() => this.catalog.batch(async () => {
        for (const [id, patch] of result.patches) {
          if (this.catalog.find(id)) await this.catalog.patch(id, patch);
        }
      }));
    }
    this.airingIssue = result.issue ?? "";
    return result.message;
  }

  onunload(): void {
    this.closed = true;
    this.api.close();
    this.changed.clear();
  }
}
