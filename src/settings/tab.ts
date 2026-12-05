import { Notice, SecretComponent, Setting, type App } from "obsidian";
import { keys } from "../domain/anime";
import type BangumiPlugin from "../main";
import { validateSettings, type Settings } from "./schema";

export function renderSettings(el: HTMLElement, app: App, settings: Settings, plugin: BangumiPlugin): void {
  const draft = {...settings, fields: {...settings.fields}};
  new Setting(el).setName("Bangumi 账号").setHeading();
  new Setting(el).setName("Access Token").setDesc("选择保存在本机 Obsidian 密钥中的令牌。")
    .addComponent(control => new SecretComponent(app, control).setValue(draft.secret)
      .onChange(value => { draft.secret = value ?? ""; }));
  new Setting(el).setName("验证连接").addButton(button => button.setButtonText("保存并验证").onClick(() => {
    button.setDisabled(true);
    void plugin.report((async () => {
      try {
        await plugin.applySettings({...draft, folder: normalizedFolder(draft.folder)});
        const runtime = await plugin.runtime();
        const account = await runtime.run(() => runtime.collections.account());
        return "已连接 Bangumi 账号 " + account.username + "。";
      } finally {
        button.setDisabled(false);
      }
    })());
  }));
  new Setting(el).setName("账号同步").addToggle(t => t.setValue(draft.sync).onChange(v => { draft.sync = v; }));
  new Setting(el).setName("播出进度").addToggle(t => t.setValue(draft.airing).onChange(v => { draft.airing = v; }));
  new Setting(el).setName("每周放送表").addToggle(t => t.setValue(draft.calendar).onChange(v => { draft.calendar = v; }));

  new Setting(el).setName("笔记与日期").setHeading();
  new Setting(el).setName("番剧清单路径").setDesc("留空使用 " + settings.folder + "/番剧清单.md。移动清单后请填入新路径。")
    .addText(t => t.setValue(draft.catalogPath).onChange(v => { draft.catalogPath = v.trim().replace(/\\/g, "/"); }));
  new Setting(el).setName("旧版笔记目录").setDesc("导入旧番剧笔记时查找此目录。")
    .addText(t => t.setValue(draft.folder).onChange(v => { draft.folder = v; }));
  new Setting(el).setName("放送日期时区").addText(t => t.setValue(draft.timezone).onChange(v => { draft.timezone = v.trim(); }));
  new Setting(el).setName("旧版笔记字段").setDesc("只在导入旧番剧笔记时使用。").setHeading();
  for (const key of keys) {
    new Setting(el).setName(key).addText(t => t.setValue(draft.fields[key]).onChange(v => { draft.fields[key] = v.trim(); }));
  }
  new Setting(el).addButton(button => button.setButtonText("保存设置").setCta().onClick(() => {
    button.setDisabled(true);
    void plugin.report((async () => {
      try {
        const value = {...draft, folder: normalizedFolder(draft.folder), fields: {...draft.fields}};
        validateSettings(value);
        await plugin.applySettings(value);
        new Notice("Bangumi 设置已保存。");
      } finally {
        button.setDisabled(false);
      }
    })());
  }));
}

function normalizedFolder(value: string): string { return value.trim().replace(/\\/g, "/").replace(/\/$/, ""); }
