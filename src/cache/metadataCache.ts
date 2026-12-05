import type { App } from "obsidian";

interface Entry<T> {
  time: number;
  value: T;
}

export const freshFor = 6 * 60 * 60 * 1000;

export class MetadataStore {
  constructor(private readonly app: App) {}

  read<T>(key: string): T | undefined {
    return this.app.loadLocalStorage("bangumi-watchlist:" + key) as T | null ?? undefined;
  }

  write<T>(key: string, value: T): void {
    this.app.saveLocalStorage("bangumi-watchlist:" + key, value);
  }

  cached<T>(key: string): Entry<T> | undefined {
    return this.read<Entry<T>>("cache:" + key);
  }

  async fetch<T>(key: string, force: boolean, request: () => Promise<T>): Promise<Entry<T>> {
    const existing = this.cached<T>(key);
    if (existing && !force && Date.now() - existing.time < freshFor) return existing;
    const value = await request();
    const entry = {time: Date.now(), value};
    try {
      const index = this.read<string[]>("cache-index") ?? [];
      const kept = [key, ...index.filter(item => item !== key)];
      for (const old of kept.splice(220)) this.write("cache:" + old, null);
      this.write("cache:" + key, entry);
      this.write("cache-index", kept);
    } catch {
      // A full local cache does not invalidate a successful network response.
    }
    return entry;
  }
}
