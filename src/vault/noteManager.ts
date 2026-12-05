import { TFolder, stringifyYaml, type App, type TFile } from "obsidian";
import { remoteKeys, weekdays, type Anime, type Key, type SyncValues } from "../domain/anime";
import { noteFilename, type Settings } from "../settings/schema";
import { readAnime, type NoteIndex, type Properties } from "./noteIndex";

export function frontmatterPatch(anime: Partial<Anime>, fields: Settings["fields"]): Properties {
  const output: Properties = Object.create(null) as Properties;
  for (const key of remoteKeys) {
    const value = anime[key];
    if (value !== undefined) output[fields[key]] = key === "air_weekday" ? weekdays[Number(value) - 1] : value;
  }
  return output;
}

export class NoteManager {
  constructor(private readonly app: App, private readonly settings: Settings,
    private readonly index: NoteIndex, private readonly active: () => boolean) {}

  private checkActive(): void {
    if (!this.active()) throw new Error("操作已结束。");
  }

  private async mkdir(): Promise<void> {
    let path = "";
    for (const segment of this.settings.folder.split("/")) {
      this.checkActive();
      path = path ? path + "/" + segment : segment;
      let entry = this.app.vault.getAbstractFileByPath(path);
      if (!entry) {
        try { await this.app.vault.createFolder(path); }
        catch (error) {
          if (!this.app.vault.getAbstractFileByPath(path)) throw error;
        }
        entry = this.app.vault.getAbstractFileByPath(path);
      }
      if (!(entry instanceof TFolder)) throw new Error("笔记目录与已有文件重名：" + path);
    }
  }

  async upsert(anime: Anime): Promise<TFile> {
    await this.index.forWrite();
    this.checkActive();
    const current = this.index.find(anime.bgm_id);
    if (current) return current.file;
    await this.mkdir();
    const fields = this.settings.fields;
    const raw: Properties = {[fields.bgm_id]: anime.bgm_id, ...frontmatterPatch(anime, fields)};
    const filename = noteFilename(this.settings.template, anime.title, anime.bgm_id);
    const root = this.settings.folder + "/";
    for (let suffix = 0; ; suffix++) {
      const fallback = suffix ? " - " + anime.bgm_id + (suffix > 1 ? "-" + suffix : "") : "";
      const path = root + filename.slice(0, -3) + fallback + ".md";
      if (this.app.vault.getAbstractFileByPath(path)) continue;
      this.checkActive();
      try {
        const file = await this.app.vault.create(path, "---\n" + stringifyYaml(raw).trimEnd() + "\n---\n\n");
        this.index.update(file, readAnime(raw, file.basename, fields));
        return file;
      } catch (error) {
        if (!this.app.vault.getAbstractFileByPath(path)) throw error;
        await this.index.forWrite();
        const found = this.index.find(anime.bgm_id);
        if (found) return found.file;
      }
    }
  }

  async editWatchedDate(id: number, value: string): Promise<string> {
    const note = this.index.find(id);
    if (!note) throw new Error("找不到番剧笔记。");
    const fields = this.settings.fields;
    if ((note.anime.watched_date ?? "") === value) return "观看时间没有变化。";
    let updated: Anime | undefined;
    this.checkActive();
    await this.app.fileManager.processFrontMatter(note.file, (raw: Properties) => {
      this.checkActive();
      const current = readAnime(raw, note.file.basename, fields);
      if (current?.bgm_id !== id || !this.index.inFolder(note.file.path) || current.watched_date !== note.anime.watched_date) {
        throw new Error("笔记已改变，请重新打开观看时间编辑器。");
      }
      raw[fields.watched_date] = value;
      updated = readAnime(raw, note.file.basename, fields);
    });
    if (updated) this.index.update(note.file, updated);
    return "已保存观看时间。";
  }

  async patch(id: number, values: Partial<Anime>, expected?: SyncValues): Promise<void> {
    const note = this.index.find(id);
    if (!note) throw new Error("找不到条目 " + id + " 的本地笔记。");
    const fields = this.settings.fields;
    const patch = frontmatterPatch(values, fields);
    if (!Object.entries(patch).some(([key, value]) => {
      const logicalKey = remoteKeys.find(field => fields[field] === key) as Key;
      return logicalKey === "air_weekday" ? values.air_weekday !== note.anime.air_weekday : value !== note.anime[logicalKey];
    })) return;
    this.checkActive();
    let updated: Anime | undefined;
    await this.app.fileManager.processFrontMatter(note.file, (raw: Properties) => {
      this.checkActive();
      const current = readAnime(raw, note.file.basename, fields);
      if (current?.bgm_id !== id || !this.index.inFolder(note.file.path)) throw new Error("笔记位置或条目 ID 已改变，请重新操作。");
      if (expected && (current.status !== expected.status || current.watched_eps !== expected.watched_eps)) {
        throw new Error("笔记的观看状态或进度已改变，请重新操作。");
      }
      for (const [key, value] of Object.entries(patch)) raw[key] = value;
      updated = readAnime(raw, note.file.basename, fields);
    });
    if (updated) this.index.update(note.file, updated);
  }
}
