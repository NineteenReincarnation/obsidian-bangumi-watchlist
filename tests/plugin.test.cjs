const assert = require("node:assert/strict");
const {createRequire} = require("node:module");
const {resolve} = require("node:path");
const {test} = require("node:test");
const {buildSync} = require("esbuild");

class Component {}
class MarkdownRenderChild {}
class TFile {}
class TFolder {}
class PluginSettingTab {}
class ItemView {}
class Plugin {
  app = new Proxy({}, {get: (_, key) => { throw new Error("Startup touched " + String(key)); }});
  registered = [];
  registerView(...args) { this.registered.push(["view", ...args]); }
  registerMarkdownCodeBlockProcessor(...args) { this.registered.push(["block", ...args]); }
  addRibbonIcon(...args) { this.registered.push(["icon", ...args]); }
  addCommand(...args) { this.registered.push(["command", ...args]); }
  addSettingTab(...args) { this.registered.push(["setting", ...args]); }
  loadData() { throw new Error("Startup read plugin settings."); }
}

const obsidian = {Component, TFile, TFolder, Plugin, PluginSettingTab, ItemView, MarkdownRenderChild};
function load(file, extra = {}) {
  const path = resolve(file);
  const [{text}] = buildSync({entryPoints: [path], external: ["obsidian"], format: "cjs",
    platform: "node", bundle: true, write: false}).outputFiles;
  const module = {exports: {}};
  const nativeRequire = createRequire(path);
  const testRequire = name => name === "obsidian" ? {...obsidian, ...extra} : nativeRequire(name);
  new Function("require", "module", "exports", text)(testRequire, module, module.exports);
  return module.exports;
}

function store() {
  const data = new Map();
  return {
    read: key => data.get(key) ?? undefined,
    write: (key, value) => { data.set(key, value); },
  };
}

test("cold startup only registers the entry points", () => {
  const {default: BangumiPlugin} = load("src/main.ts");
  const plugin = new BangumiPlugin();
  plugin.onload();
  assert.deepEqual(plugin.registered.map(([kind]) => kind),
    ["view", "block", "block", "icon", "command", "command", "command", "command", "command", "setting"]);
});

test("broadcast counts deduplicate IDs and treat today's and invalid dates as uncertain", () => {
  const {airedEstimate} = load("src/domain/anime.ts");
  const episodes = [
    {id: 1, date: "2026-12-01", position: 33},
    {id: 1, date: "2026-12-01", position: 33},
    {id: 2, date: "2026-12-01", position: 34},
    {id: 3, date: "2026-12-05", position: 35},
    {id: 4, date: "2026-12-18", position: 36},
    {id: 5, date: "2026-11-31", position: 37},
    {id: 6, date: "", position: 38},
  ];
  assert.deepEqual(airedEstimate(episodes, "2026-12-05"), {aired: 2, dated: 4, incomplete: true, todayScheduled: true});
  assert.equal(airedEstimate(episodes, "2026-12-06").aired, 3);
});

test("watch dates preserve month and text precision and handle empty dates", () => {
  const {dateKey, matchesDate, todayInZone, watchedDate} = load("src/domain/watchedDate.ts");
  assert.equal(dateKey("2024-02-29"), "2024-02-29");
  assert.equal(dateKey("2025-02-29"), "");
  assert.equal(dateKey("2026-12-4"), "2026-12-04");
  assert.equal(matchesDate("2026-12-4", "2026-12-04", false), true);
  const {monthDays} = load("src/domain/watchedDate.ts");
  assert.deepEqual(monthDays(2024, 2), {offset: 3, length: 29});
  assert.equal(matchesDate("2024-02-12", "2024-02", false), true);
  assert.equal(matchesDate("暑假补番", "暑假", false), true);
  assert.equal(matchesDate(watchedDate(null), "", true), true);
  assert.equal(todayInZone("Asia/Shanghai", new Date("2026-12-04T16:00:00Z")), "2026-12-05");
});

test("one Markdown note round-trips imported dates and body and keeps surrounding text intact", () => {
  const {decodeCatalog, encodeCatalog, fromLegacy, mergeLegacy, newCatalog} = load("src/vault/catalogFormat.ts");
  const {defaults} = load("src/settings/schema.ts");
  const fields = {...defaults.fields, watched_date: "观看时间", watched_eps: "已看"};
  const legacy = fromLegacy({bgm_id: "42", title: "A", 已看: 3, 观看时间: "2026-02", air_weekday: "周四"}, "A", fields);
  legacy.legacy = [{path: "Bangumi/A.md", body: "## 评论\n\nExample", properties: {personal: ["x"]}}];
  const rows = new Map();
  assert.equal(mergeLegacy(rows, [legacy]), 1);
  const content = "---\r\naliases: [A]\r\n---\r\n" + newCatalog(rows.values()).replaceAll("\n", "\r\n") + "\r\n我的正文\r\n";
  const parsed = decodeCatalog(content);
  assert.equal(parsed.get(42).watched_date, "2026-02");
  assert.equal(parsed.get(42).air_weekday, 4);
  assert.equal(parsed.get(42).legacy[0].body, legacy.legacy[0].body);
  assert.deepEqual(parsed.get(42).legacy[0].properties, {personal: ["x"]});
  assert.equal(mergeLegacy(parsed, [{...legacy, watched_date: "2026-03"}]), 0);
  assert.equal(parsed.get(42).watched_date, "2026-02");
  assert.equal(parsed.get(42).legacy.length, 1);
  assert.match(encodeCatalog(content, parsed.values()), /^---\r\naliases: \[A\]\r\n---/);
  assert.match(encodeCatalog(content, parsed.values()), /\r\n我的正文\r\n$/);
  assert.throws(() => decodeCatalog(content + newCatalog()), /完整/);
  assert.throws(() => decodeCatalog(newCatalog([legacy, legacy])), /数据有误/);
});

test("a thousand titles are committed in one write and the saved journal follows the write", async () => {
  const {Catalog} = load("src/vault/catalog.ts");
  const {decodeCatalog, newCatalog} = load("src/vault/catalogFormat.ts");
  const {defaults} = load("src/settings/schema.ts");
  const target = "Bangumi/番剧清单.md";
  const file = Object.assign(new TFile(), {path: target});
  let text = newCatalog() + "\nA personal note.";
  let writes = 0;
  let journal = 0;
  const vault = {getAbstractFileByPath: () => file, read: async () => text, process: async (_file, update) => {
    assert.equal(journal, 0);
    writes++;
    text = update(text);
    return text;
  }};
  const catalog = new Catalog({vault}, defaults);
  await catalog.batch(async () => {
    for (let id = 1; id <= 1000; id++) await catalog.upsert({bgm_id: id, title: "Anime " + id});
    await catalog.editWatchedDate(7, "2026");
    await catalog.patch(7, {watched_eps: 3, watched_date: "ignore this"});
    catalog.afterSave(() => { journal++; });
  });
  assert.equal(writes, 1);
  assert.equal(journal, 1);
  assert.equal(decodeCatalog(text).size, 1000);
  assert.equal(decodeCatalog(text).get(7).watched_date, "2026");
  assert.equal(decodeCatalog(text).get(7).watched_eps, 3);
  assert.match(text, /A personal note\.$/);
});

test("batch merges untouched entries and detects a conflicting edit of the same entry", async () => {
  const {Catalog} = load("src/vault/catalog.ts");
  const {decodeCatalog, newCatalog} = load("src/vault/catalogFormat.ts");
  const {defaults} = load("src/settings/schema.ts");
  const direct = [{bgm_id: 1, title: "A", watched_eps: 0}, {bgm_id: 2, title: "B", watched_eps: 0}];
  const file = Object.assign(new TFile(), {path: "Bangumi/番剧清单.md"});
  let text = newCatalog(direct);
  const vault = {getAbstractFileByPath: () => file, read: async () => text, process: async (_file, update) => text = update(text)};
  const catalog = new Catalog({vault}, defaults);
  await catalog.batch(async () => {
    await catalog.patch(1, {watched_eps: 1});
    text = newCatalog([direct[0], {...direct[1], watched_eps: 2}]);
  });
  assert.equal(decodeCatalog(text).get(2).watched_eps, 2);
  await assert.rejects(catalog.batch(async () => {
    await catalog.patch(1, {watched_eps: 3});
    text = newCatalog([{...direct[0], watched_eps: 6}, {...direct[1], watched_eps: 2}]);
    catalog.afterSave(() => assert.fail("The journal must remain pending."));
  }), /已改变/);
  assert.equal(decodeCatalog(text).get(1).watched_eps, 6);
});

test("sync compares fields against their last shared values", () => {
  const {compare} = load("src/sync/collectionSync.ts");
  assert.equal(compare(8, 10, 8), "pull");
  assert.equal(compare(8, 6, 6), "push");
  assert.equal(compare(8, 8, 6), "equal");
  assert.equal(compare(8, 6, 7), "conflict");
  assert.equal(compare(8, 6, undefined), "conflict");
  assert.equal(compare(undefined, 6, undefined), "pull");
});

test("a retry after a lost response reuses the same episode plan without double-counting", async () => {
  const {pushProgress, planProgress} = load("src/sync/progressSync.ts");
  const episodes = [
    {id: 1, position: 29, state: 2},
    {id: 2, position: 30, state: 0},
    {id: 3, position: 31, state: 2},
  ];
  assert.deepEqual(planProgress(episodes, 3).ids, [2]);
  assert.deepEqual(planProgress(episodes, 1).ids, [3]);
  const state = store();
  let writes = 0;
  const api = {
    setEpisodes: async (_, ids) => {
      assert.deepEqual(ids, [2]);
      writes++;
      episodes[1].state = 2;
      throw new Error("lost response");
    },
    episodes: async () => structuredClone(episodes),
  };
  await assert.rejects(pushProgress(api, state, "journal", 42, structuredClone(episodes), 3, false), /lost response/);
  await pushProgress(api, state, "journal", 42, structuredClone(episodes), 3, false);
  assert.equal(writes, 1);
});

test("a concurrent watch on an unrelated episode leaves the retry unapplied", async () => {
  const {pushProgress} = load("src/sync/progressSync.ts");
  const episodes = [2, 0, 2].map((state, i) => ({id: i + 1, position: i + 1, state}));
  const state = store();
  state.write("journal", {from: 1, to: 2, ids: [2], before: [0]});
  const api = {setEpisodes: async () => assert.fail("An unrelated watch already brought the count to the desired value.")};
  await assert.rejects(pushProgress(api, state, "journal", 42, episodes, 2, false), /其他章节/);
});

test("a local plus-one survives disconnection and syncs the exact next unwatched episode", async () => {
  const {CollectionSync} = load("src/sync/collectionSync.ts");
  const state = store();
  const local = {bgm_id: 7, title: "Example", status: "在看", watched_eps: 2};
  const remote = {...local};
  const episodes = [2, 2, 0, 0].map((state, i) => ({id: 100 + i, position: i + 1, state}));
  let offline = true;
  const api = {
    me: async () => {
      if (offline) throw new Error("offline");
      return {id: 1, username: "test"};
    },
    entry: async () => ({...remote}),
    collections: async () => [{...remote}],
    episodes: async () => structuredClone(episodes),
    setEpisodes: async (id, ids, watched) => {
      assert.equal(id, 7);
      assert.deepEqual(ids, [102]);
      assert.equal(watched, true);
      episodes[2].state = 2;
      remote.watched_eps = 3;
    },
  };
  const catalog = {find: () => local, ready: async () => {}, all: () => [local], afterSave: done => done(),
    patch: async (_, changes) => Object.assign(local, Object.fromEntries(
      Object.entries(changes).filter(([, value]) => value !== undefined)))};
  const sync = new CollectionSync(api, state, catalog, "token", () => true);
  assert.match(await sync.edit(7, {watched_eps: 3}, true), /等待同步/);
  assert.equal(local.watched_eps, 3);
  assert.equal(sync.pending(7), true);
  offline = false;
  await sync.sync();
  assert.equal(sync.pending(7), false);
  assert.equal(remote.watched_eps, 3);
  assert.equal(local.watched_eps, 3);
});

test("Bangumi requests share in-flight reads and bound transport concurrency", async () => {
  const requests = [];
  let inflight = 0;
  let peak = 0;
  const {Bangumi} = load("src/api/bangumi.ts", {
    requestUrl: async options => {
      requests.push(options);
      peak = Math.max(peak, ++inflight);
      await new Promise(resolve => setTimeout(resolve, 5));
      inflight--;
      return {status: 200, json: {data: [{id: 1, ep: 1, sort: 1, airdate: ""}], total: 1}};
    },
  });
  const api = new Bangumi("secret", () => true);
  await Promise.all([api.episodes(1, false), api.episodes(1, false), ...[2, 3, 4, 5].map(id => api.episodes(id, false))]);
  assert.equal(requests.length, 5);
  assert.equal(peak, 3);
  assert.equal(requests.some(request => Object.hasOwn(request.headers, "Authorization")), false);
  api.close();
  await assert.rejects(api.episodes(6, false), /操作已结束/);
});

test("legacy calendar cover links are normalized before cards display them", async () => {
  const {websiteImage} = load("src/domain/anime.ts");
  const insecure = "http://lain.bgm.tv/pic/cover/c/1c/b4/390200_Z9jPp.jpg";
  assert.equal(websiteImage(insecure), insecure.replace("http:", "https:"));
  assert.equal(websiteImage("//lain.bgm.tv/pic/cover.jpg"), "https://lain.bgm.tv/pic/cover.jpg");
  assert.equal(websiteImage("http://elsewhere.example/cover.jpg"), undefined);
  const {Bangumi} = load("src/api/bangumi.ts", {requestUrl: async () => ({
    status: 200,
    json: Array.from({length: 7}, (_, i) => ({
      weekday: {id: i + 1},
      items: i === 0 ? [{id: 390200, type: 2, name: "Anime", images: {common: "", grid: insecure}}] : [],
    })),
  })});
  const api = new Bangumi("", () => true);
  assert.equal((await api.calendar())[0].anime.cover, insecure.replace("http:", "https:"));
});

test("automatic airing refresh recovers legacy calendar covers and reuses fresh metadata", async () => {
  const {AiringSync} = load("src/sync/airingSync.ts");
  const {MetadataStore} = load("src/cache/metadataCache.ts");
  const memory = store();
  const state = new MetadataStore({loadLocalStorage: memory.read, saveLocalStorage: memory.write});
  state.write("cache:calendar", {time: Date.now(), value: [{weekday: 1, anime: {bgm_id: 7, title: "Legacy"}}]});
  let calendars = 0;
  let episodes = 0;
  const api = {
    calendar: async () => {
      calendars++;
      return [{weekday: 2, anime: {bgm_id: 7, title: "Anime", cover: "https://lain.bgm.tv/pic/new.jpg"}}];
    },
    episodes: async id => {
      episodes++;
      return [{id, position: 1, date: id === 7 ? "2001-12-03" : ""}];
    },
  };
  const sync = new AiringSync(api, state, {airing: true, timezone: "Asia/Shanghai"}, () => true);
  const entries = [
    {bgm_id: 7, title: "Anime", status: "在看", watched_eps: 0, total_eps: 12},
    {bgm_id: 8, title: "Undated", status: "在看", watched_eps: 0},
    {bgm_id: 9, title: "Completed broadcast", status: "在看", aired_eps: 12, total_eps: 12},
  ];
  const result = await sync.refresh(entries, false);
  assert.deepEqual(result.patches.get(7), {aired_eps: 1, air_weekday: 2});
  assert.equal(result.patches.has(8), false);
  assert.equal(result.patches.has(9), false);
  assert.equal(sync.calendar().value[0].anime.cover, "https://lain.bgm.tv/pic/new.jpg");
  assert.equal(sync.progress(8).aired, undefined);
  await sync.refresh(entries, false);
  assert.equal(calendars, 1);
  assert.equal(episodes, 2);
});

test("offline range mark fills gaps and preserves watched episodes past the selected number", async () => {
  const {CollectionSync} = load("src/sync/collectionSync.ts");
  const state = store();
  const local = {bgm_id: 7, title: "Example", status: "在看", watched_eps: 2, total_eps: 5};
  const remote = {...local};
  const episodes = [2, 0, 0, 2, 0].map((state, i) => ({id: 100 + i, position: i + 1, state}));
  let online = false;
  const api = {
    me: async () => { if (!online) throw new Error("offline"); return {id: 1, username: "test"}; },
    collections: async () => [{...remote}],
    entry: async () => ({...remote}),
    episodes: async () => structuredClone(episodes),
    setEpisodes: async (id, ids, watched) => {
      assert.equal(id, 7);
      assert.deepEqual(ids, [101, 102]);
      assert.equal(watched, true);
      for (const ep of episodes) if (ids.includes(ep.id)) ep.state = 2;
      remote.watched_eps = 4;
    },
  };
  const catalog = {find: () => local, ready: async () => {}, all: () => [local], afterSave: done => done(),
    patch: async (_, changes) => Object.assign(local, Object.fromEntries(
      Object.entries(changes).filter(([, value]) => value !== undefined)))};
  const sync = new CollectionSync(api, state, catalog, "token", () => true);
  assert.match(await sync.markThrough(7, 3, true), /等待同步/);
  assert.equal(local.watched_eps, 3);
  online = true;
  await sync.sync();
  assert.deepEqual(episodes.map(ep => ep.state), [2, 2, 2, 2, 0]);
  assert.equal(local.watched_eps, 4);
  assert.equal(sync.pending(7), false);
});
