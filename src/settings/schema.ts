import { keys, type Key } from "../domain/anime";

export interface Settings {
  folder: string;
  catalogPath: string;
  fields: Record<Key, string>;
  secret: string;
  sync: boolean;
  airing: boolean;
  calendar: boolean;
  timezone: string;
}

export const defaults: Settings = {
  folder: "Bangumi",
  catalogPath: "",
  fields: Object.fromEntries(keys.map(key => [key, key])) as Settings["fields"],
  secret: "",
  sync: true,
  airing: true,
  calendar: true,
  timezone: "Asia/Shanghai",
};

export function validateSettings(value: Settings): void {
  const folder = value.folder;
  const forbiddenName = /[<>:"|?*\x00-\x1f]/;
  if (!folder || /^(?:[/\\]|[A-Za-z]:)/.test(folder) || folder.split(/[\\/]/).some(part =>
    !part || part.startsWith(".") || forbiddenName.test(part) || /[ .]$/.test(part))) {
    throw new Error("请输入仓库内的普通目录，例如 Anime/Bangumi。");
  }
  if (value.catalogPath && (!value.catalogPath.endsWith(".md") ||
      value.catalogPath.split("/").some(part => !part || part.startsWith(".") || forbiddenName.test(part) ||
        part.includes("\\") || /[ .]$/.test(part)))) {
    throw new Error("请输入仓库内的 Markdown 路径，例如 Bangumi/番剧清单.md。");
  }
  const names = keys.map(key => value.fields[key]);
  if (names.some(name => !name || name.trim() !== name || /[\r\n]/.test(name) ||
      ["__proto__", "constructor", "prototype", "position"].includes(name.toLowerCase())) ||
      new Set(names.map(name => name.toLocaleLowerCase())).size !== names.length ||
      value.fields.watched_date !== "watched_date" && keys.some(key => key !== "watched_date" && value.fields[key].toLowerCase() === "watched_date")) {
    throw new Error("属性名称必须唯一，观看时间字段为本地专用。");
  }
  try {
    new Intl.DateTimeFormat("en", {timeZone: value.timezone});
  } catch {
    throw new Error("请输入有效时区，例如 Asia/Shanghai。");
  }
}
