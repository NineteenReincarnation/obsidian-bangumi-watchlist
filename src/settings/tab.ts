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
  new Setting(el).setName("笔记目录").setDesc("仓库相对路径。更改前可在文件列表中移动已有笔记。")
    .addText(t => t.setValue(draft.folder).onChange(v => { draft.folder = v; }));
  new Setting(el).setName("新笔记文件名").setDesc("支持 {title} 和 {id}。")
    .addText(t => t.setValue(draft.template).onChange(v => { draft.template = v; }));
  new Setting(el).setName("放送日期时区").addText(t => t.setValue(draft.timezone).onChange(v => { draft.timezone = v.trim(); }));
  new Setting(el).setName("Frontmatter 字段映射").setDesc("已有笔记的属性可通过 Obsidian 属性菜单重命名。").setHeading();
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
