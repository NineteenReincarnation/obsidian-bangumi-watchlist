import { Component, Modal, Notice, Setting, type App } from "obsidian";
import { statuses, type Anime, type Status } from "../domain/anime";
import type { Runtime } from "../runtime";
import { renderCover } from "./cover";

export class SearchModal extends Modal {
  readonly lifecycle = new Component();
  onClosed?: () => void;
  private generation = 0;

  constructor(app: App, private readonly runtime: Runtime) { super(app); }

  onOpen(): void {
    this.setTitle("搜索 Bangumi 动画");
    this.contentEl.addClass("bangumi-panel");
    const form = this.contentEl.createEl("form", {cls: "bangumi-toolbar"});
    const input = form.createEl("input", {type: "search", placeholder: "中文名或日文原名", attr: {"aria-label": "动画标题"}});
    form.createEl("button", {text: "搜索", type: "submit", cls: "bangumi-primary"});
    let status: Status = "想看";
    new Setting(this.contentEl).setName("添加为").addDropdown(select => {
      for (const value of statuses) select.addOption(value, value);
      select.setValue(status).onChange(value => { status = value as Status; });
    });
    const results = this.contentEl.createDiv();
    const load = async (query: string, offset: number) => {
      const generation = ++this.generation;
      results.empty();
      results.createEl("p", {text: "正在搜索…", attr: {role: "status"}});
      try {
        const page = await this.runtime.api.search(query, offset);
        if (generation !== this.generation) return;
        results.empty();
        if (!page.rows.length) results.createEl("p", {text: "没有找到动画。"});
        const list = results.createDiv({cls: "bangumi-search-results"});
        for (const anime of page.rows) {
          const row = list.createDiv({cls: "bangumi-search-row"});
          renderCover(row, anime, true);
          const copy = row.createDiv({cls: "bangumi-card-main"});
          copy.createEl("h3", {cls: "bangumi-title", text: anime.title});
          const meta = copy.createDiv({cls: "bangumi-meta"});
          if (anime.originalTitle) meta.createSpan({text: anime.originalTitle});
          if (anime.releaseDate) meta.createSpan({text: anime.releaseDate});
          if (anime.total_eps) meta.createSpan({text: anime.total_eps + " 集"});
          if (anime.summary) copy.createEl("p", {text: anime.summary});
          const add = row.createEl("button", {text: "加入", type: "button", attr: {"aria-label": "添加 " + anime.title}});
          add.addEventListener("click", () => {
            add.disabled = true;
            void this.add(anime, status, generation).finally(() => { add.disabled = false; });
          });
        }
        const controls = results.createDiv({cls: "bangumi-toolbar"});
        if (offset) controls.createEl("button", {text: "上一页"}).addEventListener("click", () => void load(query, Math.max(0, offset - 20)));
        if (page.more) controls.createEl("button", {text: "下一页"}).addEventListener("click", () => void load(query, offset + 20));
      } catch (error) {
        if (generation !== this.generation) return;
        results.empty();
        results.createEl("p", {text: error instanceof Error ? error.message : String(error), attr: {role: "alert"}});
      }
    };
    form.addEventListener("submit", event => {
      event.preventDefault();
      const query = input.value.trim();
      if (query) void load(query, 0);
    });
    input.focus();
  }

  private async add(anime: Anime, status: Status, generation: number): Promise<void> {
    try {
      const message = await this.runtime.run(() => this.runtime.collections.add(anime, status, this.runtime.settings.sync));
      void this.runtime.refreshAiring();
      if (generation === this.generation) {
        new Notice(message);
        this.close();
      }
    } catch (error) {
      if (generation === this.generation) new Notice(error instanceof Error ? error.message : String(error));
    }
  }

  onClose(): void {
    this.generation++;
    this.contentEl.empty();
    const closed = this.onClosed;
    this.onClosed = undefined;
    closed?.();
  }
}
