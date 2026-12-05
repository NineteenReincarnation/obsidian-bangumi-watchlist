import { count, statuses, weekdayValue, websiteImage, type Anime, type Status } from "../domain/anime";
import { watchedDate } from "../domain/watchedDate";
import type { Settings } from "../settings/schema";

export const dashboardLanguage = "bangumi-watchlist";
export const dataLanguage = "bangumi-watchlist-data";
const fence = "```";

export interface LegacyNote { path: string; body: string; properties?: Record<string, unknown> }
export interface CatalogEntry extends Anime { legacy?: LegacyNote[] }

function block(content: string): RegExpMatchArray {
  const expression = new RegExp("^" + fence + dataLanguage + "[ \\t]*\\r?\\n([\\s\\S]*?)^" + fence + "[ \\t]*(?=\\r?$)", "gm");
  const matches = [...content.matchAll(expression)];
  if (matches.length !== 1) throw new Error("番剧清单需要一个完整的 " + dataLanguage + " 区块。");
  return matches[0];
}

export function decodeCatalog(content: string): Map<number, CatalogEntry> {
  const rows = new Map<number, CatalogEntry>();
  for (const [index, line] of block(content)[1].split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line) as CatalogEntry;
      const id = count(record?.bgm_id);
      if (!id || typeof record.title !== "string" || rows.has(id)) throw new Error();
      rows.set(id, {...record, bgm_id: id});
    } catch {
      throw new Error("番剧清单数据有误，请检查数据区第 " + (index + 1) + " 行，或恢复该笔记的上一版。");
    }
  }
  return rows;
}

export function encodeCatalog(content: string, rows: Iterable<CatalogEntry>): string {
  const section = block(content);
  const start = section.index ?? 0;
  const nl = section[0].includes("\r\n") ? "\r\n" : "\n";
  const data = [fence + dataLanguage, ...Array.from(rows, row => JSON.stringify(row)), fence].join(nl);
  return content.slice(0, start) + data + content.slice(start + section[0].length);
}

export function newCatalog(rows: Iterable<CatalogEntry> = []): string {
  return encodeCatalog([fence + dashboardLanguage, fence, "", fence + dataLanguage, fence, ""].join("\n"), rows);
}

export function fromLegacy(raw: Record<string, unknown>, titleFallback: string, fields: Settings["fields"]): CatalogEntry | undefined {
  const bgm_id = count(raw[fields.bgm_id]);
  if (!bgm_id) return;
  const status = raw[fields.status] as Status;
  const title = raw[fields.title];
  return {
    bgm_id,
    title: typeof title === "string" && title.trim() ? title.trim() : titleFallback,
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

export function mergeLegacy(rows: Map<number, CatalogEntry>, candidates: CatalogEntry[]): number {
  let added = 0;
  for (const candidate of candidates) {
    const current = rows.get(candidate.bgm_id);
    if (!current) {
      rows.set(candidate.bgm_id, candidate);
      added++;
      continue;
    }
    if (!candidate.legacy?.length) continue;
    const seen = new Set(current.legacy?.map(note => note.path));
    const legacy = candidate.legacy.filter(note => !seen.has(note.path));
    if (legacy.length) rows.set(candidate.bgm_id, {...current, legacy: [...current.legacy ?? [], ...legacy]});
  }
  return added;
}
