import { setIcon } from "obsidian";
import { websiteImage, type Anime } from "../domain/anime";

export function renderCover(parent: HTMLElement, anime: Anime, enabled: boolean): void {
  const frame = parent.createDiv({cls: "bangumi-cover"});
  const icon = frame.createSpan({cls: "bangumi-cover-icon", attr: {"aria-hidden": "true"}});
  setIcon(icon, "clapperboard");
  const url = enabled ? websiteImage(anime.cover) : undefined;
  if (!url) return;
  const img = frame.createEl("img", {attr: {alt: anime.title + " 封面", loading: "lazy",
    decoding: "async", referrerpolicy: "no-referrer"}});
  img.addEventListener("error", () => img.remove(), {once: true});
  img.src = url;
}
