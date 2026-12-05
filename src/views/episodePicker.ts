import { Modal, type App } from "obsidian";
import type { Anime } from "../domain/anime";
import type { Runtime } from "../runtime";

export function episodePicker(app: App, anime: Anime, runtime: Runtime,
  submit: (through: number) => void): Modal {
  const modal = new Modal(app).setTitle("批量标记已看");
  const body = modal.contentEl.createDiv({cls: "bangumi-picker"});
  body.createEl("p", {cls: "bangumi-picker-title", text: anime.title});
  body.createEl("p", {cls: "bangumi-picker-description", text: "已看 " + (anime.watched_eps ?? 0) + " 集。选择要标记到第几集。"});
  const choices = body.createDiv({cls: "bangumi-picker-episodes", attr: {role: "group", "aria-label": "选定集数"}});
  const footer = body.createDiv({cls: "bangumi-picker-footer"});
  const summary = footer.createDiv({cls: "bangumi-picker-selection", attr: {role: "status"}});
  const save = footer.createEl("button", {text: "标为已看", cls: "mod-cta", type: "button"});
  let alive = true;
  let through = 0;
  modal.onClose = () => { alive = false; };
  save.disabled = true;

  function choose(value: number): void {
    through = value;
    const buttons = choices.querySelectorAll<HTMLButtonElement>("button[data-episode]");
    for (const button of buttons) button.setAttribute("aria-pressed", String(Number(button.dataset.episode) === value));
    summary.setText(value ? "将前 " + value + " 集标为已看" : "请选择集数");
    save.disabled = !value;
  }

  function render(total: number): void {
    choices.empty();
    if (!total) {
      summary.setText("Bangumi 暂无本篇集数。");
      return;
    }
    const suggested = Math.min((anime.watched_eps ?? 0) + 1, total);
    if (total <= 30) {
      const grid = choices.createDiv({cls: "bangumi-day-grid bangumi-episode-grid"});
      for (let value = 1; value <= total; value++) {
        const button = grid.createEl("button", {text: String(value), type: "button",
          attr: {"data-episode": String(value), "aria-label": "看到第 " + value + " 集"}});
        button.addEventListener("click", () => choose(value));
      }
    } else {
      const select = choices.createEl("select", {attr: {"aria-label": "看到第几集"}});
      for (let value = 1; value <= total; value++) select.createEl("option", {value: String(value), text: "第 " + value + " 集"});
      select.value = String(suggested);
      select.addEventListener("change", () => choose(Number(select.value)));
    }
    choose(suggested);
  }

  const known = anime.total_eps || runtime.airing.knownEpisodeCount(anime.bgm_id);
  if (known) {
    render(known);
  } else {
    summary.setText("正在获取本篇集数…");
    void runtime.airing.episodeCount(anime.bgm_id).then(total => {
      if (alive) render(total);
    }).catch(error => {
      if (alive) summary.setText(error instanceof Error ? error.message : String(error));
    });
  }

  save.addEventListener("click", () => { if (through) submit(through); });
  return modal;
}
