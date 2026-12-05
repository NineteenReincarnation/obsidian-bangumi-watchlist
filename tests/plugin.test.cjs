const assert = require("node:assert/strict");
const {createRequire} = require("node:module");
const {resolve} = require("node:path");
const {test} = require("node:test");
const {buildSync} = require("esbuild");

class Component {}
class TFile {}
class TFolder {}
class PluginSettingTab {}
class ItemView {}
class Plugin {
  app = new Proxy({}, {get: (_, key) => { throw new Error("Startup touched " + String(key)); }});
  registered = [];
  registerView(...args) { this.registered.push(["view", ...args]); }
  addRibbonIcon(...args) { this.registered.push(["icon", ...args]); }
  addCommand(...args) { this.registered.push(["command", ...args]); }
  addSettingTab(...args) { this.registered.push(["setting", ...args]); }
  loadData() { throw new Error("Startup read plugin settings."); }
}

const obsidian = {Component, TFile, TFolder, Plugin, PluginSettingTab, ItemView};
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
    ["view", "icon", "command", "command", "command", "command", "setting"]);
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
  assert.deepEqual(airedEstimate(episodes, "2026-12-05"), {aired: 2, incomplete: true, todayScheduled: true});
  assert.equal(airedEstimate(episodes, "2026-12-06").aired, 3);
});

test("watch dates preserve month and text precision and handle empty dates", () => {
  const {dateKey, matchesDate, todayInZone, watchedDate} = load("src/domain/watchedDate.ts");
  assert.equal(dateKey("2024-02-29"), "2024-02-29");
  assert.equal(dateKey("2025-02-29"), "");
  assert.equal(matchesDate("2024-02-12", "2024-02", false), true);
  assert.equal(matchesDate("暑假补番", "暑假", false), true);
  assert.equal(matchesDate(watchedDate(null), "", true), true);
  assert.equal(todayInZone("Asia/Shanghai", new Date("2026-12-04T16:00:00Z")), "2026-12-05");
});

test("note writes use current properties and protect watched_date, custom values and body", async () => {
  const {NoteManager} = load("src/vault/noteManager.ts");
  const {defaults, validateSettings} = load("src/settings/schema.ts");
  const settings = {...defaults, fields: {...defaults.fields, watched_date: "观看时间", watched_eps: "已看"}};
  validateSettings(settings);
  assert.throws(() => validateSettings({...settings, fields: {...settings.fields, rating: "watched_date"}}));
  const file = {basename: "A", path: "Bangumi/A.md"};
  const frontmatter = {bgm_id: "42", title: "A", 已看: 3, 观看时间: "2026-02", personal: ["x"], air_weekday: "周四"};
  const body = "# Notes\n\nMy review.\n";
  const note = {file, anime: {bgm_id: 42, title: "A", watched_eps: 3, watched_date: "2026-02", air_weekday: 4}};
  const index = {find: () => note, inFolder: () => true, update: (_, anime) => { note.anime = anime; }};
  const app = {fileManager: {processFrontMatter: async (_, write) => write(frontmatter)}};
  const manager = new NoteManager(app, settings, index, () => true);
  await manager.patch(42, {watched_eps: 4, watched_date: "garbage", air_weekday: 5}, {watched_eps: 3});
  assert.deepEqual(frontmatter, {bgm_id: "42", title: "A", 已看: 4, 观看时间: "2026-02", personal: ["x"], air_weekday: "周五"});
  assert.equal(body, "# Notes\n\nMy review.\n");
  await assert.rejects(manager.patch(42, {watched_eps: 5}, {watched_eps: 3}), /已改变/);
  await manager.editWatchedDate(42, "");
  assert.equal(frontmatter.观看时间, "");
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
  const index = {find: () => ({anime: local}), forWrite: async () => {}, all: () => [{anime: local}]};
  const notes = {patch: async (_, changes) => Object.assign(local, Object.fromEntries(
    Object.entries(changes).filter(([, value]) => value !== undefined)))};
  const sync = new CollectionSync(api, state, index, notes, "token", () => true);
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
