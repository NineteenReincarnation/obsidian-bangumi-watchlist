import { Modal, setIcon, type App } from "obsidian";
import { dateKey, monthDays, todayInZone } from "../domain/watchedDate";
import type { Anime } from "../domain/anime";

const dayNames = ["一", "二", "三", "四", "五", "六", "日"];

export function watchDatePicker(app: App, anime: Anime, timezone: string, saveDate: (value: string) => void): Modal {
  const modal = new Modal(app).setTitle("选择观看时间");
  const body = modal.contentEl.createDiv({cls: "bangumi-picker"});
  body.createEl("p", {cls: "bangumi-picker-title", text: anime.title});
  const today = todayInZone(timezone);
  const current = anime.watched_date ?? "";
  let selected = dateKey(current) || current;
  let [year, month] = (dateKey(current) || today).split("-").map(Number);
  const currentYear = Number(today.slice(0, 4));
  const firstYear = Math.min(1900, year);
  const lastYear = Math.max(currentYear + 20, year);
  const nav = body.createDiv({cls: "bangumi-picker-nav"});
  const prev = nav.createEl("button", {cls: "bangumi-picker-arrow", attr: {type: "button", "aria-label": "上个月"}});
  setIcon(prev, "chevron-left");
  const years = nav.createEl("select", {attr: {"aria-label": "年份"}});
  for (let value = lastYear; value >= firstYear; value--) {
    years.createEl("option", {text: value + " 年", value: String(value)});
  }
  const months = nav.createEl("select", {attr: {"aria-label": "月份"}});
  for (let value = 1; value <= 12; value++) months.createEl("option", {text: value + " 月", value: String(value)});
  const next = nav.createEl("button", {cls: "bangumi-picker-arrow", attr: {type: "button", "aria-label": "下个月"}});
  setIcon(next, "chevron-right");
  const weekdays = body.createDiv({cls: "bangumi-day-grid bangumi-picker-weekdays", attr: {"aria-hidden": "true"}});
  for (const label of dayNames) weekdays.createSpan({text: label});
  const days = body.createDiv({cls: "bangumi-day-grid", attr: {role: "group", "aria-label": "选择日期"}});
  const footer = body.createDiv({cls: "bangumi-picker-footer"});
  const summary = footer.createDiv({cls: "bangumi-picker-selection", attr: {role: "status"}});
  const actions = footer.createDiv({cls: "bangumi-picker-actions"});
  const pickToday = actions.createEl("button", {text: "今天", type: "button"});
  const pickMonth = actions.createEl("button", {text: "仅记这个月", type: "button"});
  const clear = actions.createEl("button", {text: "清除", type: "button"});
  const save = actions.createEl("button", {text: "保存", cls: "mod-cta", type: "button"});

  function render(): void {
    years.value = String(year);
    months.value = String(month);
    prev.disabled = year === firstYear && month === 1;
    next.disabled = year === lastYear && month === 12;
    days.empty();
    const monthKey = year + "-" + String(month).padStart(2, "0");
    const {offset, length} = monthDays(year, month);
    for (let gap = 0; gap < offset; gap++) days.createSpan();
    for (let day = 1; day <= length; day++) {
      const key = monthKey + "-" + String(day).padStart(2, "0");
      const button = days.createEl("button", {text: String(day), type: "button",
        cls: key === today ? "bangumi-picker-today" : "",
        attr: {"aria-label": key, "aria-pressed": String(selected === key)}});
      button.addEventListener("click", () => { selected = key; render(); days.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus(); });
    }
    summary.setText(selected || "未填写时间");
    save.disabled = selected === current;
    clear.disabled = !selected;
    pickMonth.setAttribute("aria-pressed", String(selected === monthKey));
  }

  const changeMonth = (direction: number) => {
    const offset = year * 12 + month - 1 + direction;
    year = Math.floor(offset / 12);
    month = offset % 12 + 1;
    render();
  };
  prev.addEventListener("click", () => changeMonth(-1));
  next.addEventListener("click", () => changeMonth(1));
  years.addEventListener("change", () => { year = Number(years.value); render(); });
  months.addEventListener("change", () => { month = Number(months.value); render(); });
  pickToday.addEventListener("click", () => {
    selected = today;
    [year, month] = today.split("-").map(Number);
    render();
  });
  pickMonth.addEventListener("click", () => { selected = year + "-" + String(month).padStart(2, "0"); render(); });
  clear.addEventListener("click", () => { selected = ""; render(); });
  save.addEventListener("click", () => saveDate(selected));
  render();
  return modal;
}
