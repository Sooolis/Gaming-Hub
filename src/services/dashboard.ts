import { convertFileSrc } from "@tauri-apps/api/core";
import type { Game } from "./games";
import { duration } from "./statistics";

export type Widget = "recent" | "favorites" | "time";
export type DashboardSettings = { enabled: boolean; order: Widget[]; visible: Widget[]; limit: number };
const titles: Record<Widget, string> = {
  recent: "Reprendre une partie", favorites: "Favoris", time: "Les plus joués",
};
const widgets: Widget[] = ["recent", "favorites", "time"];
const key = "gaming-hub.dashboard";
const defaults: DashboardSettings = { enabled: true, order: [...widgets], visible: [...widgets], limit: 3 };

export function normalizeDashboard(value: unknown): DashboardSettings {
  const data = value && typeof value === "object" ? value as Partial<DashboardSettings> : {};
  const valid = (list: unknown): Widget[] => Array.isArray(list)
    ? [...new Set(list.filter((w): w is Widget => widgets.includes(w)))] : [];
  const order = valid(data.order);
  return {
    enabled: typeof data.enabled === "boolean" ? data.enabled : defaults.enabled,
    order: [...order, ...widgets.filter(w => !order.includes(w))],
    visible: Array.isArray(data.visible) ? valid(data.visible) : [...defaults.visible],
    limit: [3, 5, 8].includes(data.limit || 0) ? data.limit! : defaults.limit,
  };
}

export function getDashboardSettings(): DashboardSettings {
  try { return normalizeDashboard(JSON.parse(localStorage.getItem(key) || "null")); }
  catch { return normalizeDashboard(null); }
}

export function saveDashboardSettings(settings: DashboardSettings) {
  localStorage.setItem(key, JSON.stringify(normalizeDashboard(settings)));
}

export function widgetGames(widget: Widget, games: Game[], times: Record<string, number>, limit: number): Game[] {
  const matches = games.filter(g => widget === "recent" ? !!g.lastPlayed :
    widget === "favorites" ? g.favorite : (times[g.id] || 0) > 0);
  return matches.sort((a, b) => {
    if (widget === "recent") return (b.lastPlayed || 0) - (a.lastPlayed || 0);
    if (widget === "time") return (times[b.id] || 0) - (times[a.id] || 0);
    return a.name.localeCompare(b.name, "fr");
  }).slice(0, limit);
}

function makeButton(text: string, action: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "scan-games-btn";
  button.textContent = text;
  button.onclick = action;
  return button;
}

export function configureDashboard(onChange: () => void) {
  const dialog = document.createElement("dialog");
  dialog.className = "remove-dialog dashboard-dialog";
  let settings = getDashboardSettings();
  function draw() {
    dialog.replaceChildren();
    const heading = document.createElement("h2");
    heading.textContent = "Personnaliser l’accueil";
    dialog.append(heading);
    const toggle = (text: string, checked: boolean, change: (checked: boolean) => void) => {
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.type = "checkbox"; input.checked = checked;
      input.onchange = () => change(input.checked);
      label.append(input, document.createTextNode(text));
      return label;
    };
    dialog.append(toggle("Afficher le tableau de bord", settings.enabled, checked => { settings.enabled = checked; }));
    settings.order.forEach((widget, index) => {
      const row = document.createElement("div");
      row.className = "dashboard-setting-row";
      row.append(toggle(titles[widget], settings.visible.includes(widget), checked => {
        settings.visible = checked ? [...settings.visible.filter(w => w !== widget), widget] :
          settings.visible.filter(w => w !== widget);
      }));
      const move = (offset: number) => {
        const next = index + offset;
        if (next < 0 || next >= settings.order.length) return;
        [settings.order[index], settings.order[next]] = [settings.order[next], settings.order[index]];
        draw();
      };
      const up = makeButton("↑", () => move(-1));
      const down = makeButton("↓", () => move(1));
      up.setAttribute("aria-label", `Monter ${titles[widget]}`);
      down.setAttribute("aria-label", `Descendre ${titles[widget]}`);
      up.disabled = index === 0; down.disabled = index === settings.order.length - 1;
      row.append(up, down); dialog.append(row);
    });
    const label = document.createElement("label");
    label.textContent = "Jeux par section ";
    const select = document.createElement("select");
    for (const n of [3, 5, 8]) select.add(new Option(String(n), String(n)));
    select.value = String(settings.limit);
    select.onchange = () => { settings.limit = Number(select.value); };
    label.append(select); dialog.append(label);
    const actions = document.createElement("div");
    actions.className = "dialog-actions";
    actions.append(
      makeButton("Par défaut", () => { settings = normalizeDashboard(null); draw(); }),
      makeButton("Annuler", () => dialog.close()),
      makeButton("Enregistrer", () => { saveDashboardSettings(settings); dialog.close(); onChange(); }),
    );
    dialog.append(actions);
  }
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  document.body.append(dialog);
  draw(); dialog.showModal();
}

export function renderDashboard(
  container: HTMLElement, games: Game[], times: Record<string, number>,
  launch: (game: Game) => Promise<void>, refresh: () => void,
) {
  const settings = getDashboardSettings();
  container.replaceChildren();
  const heading = document.createElement("div");
  heading.className = "dashboard-heading";
  const title = document.createElement("h2");
  title.textContent = "Accès rapide";
  heading.append(title, makeButton("Personnaliser", () => configureDashboard(refresh)));
  container.append(heading);
  if (!settings.enabled) {
    const hint = document.createElement("p");
    hint.textContent = "Tableau de bord masqué.";
    container.append(hint);
    return;
  }
  for (const widget of settings.order.filter(w => settings.visible.includes(w))) {
    const section = document.createElement("section");
    section.className = "dashboard-widget";
    const heading = document.createElement("h3");
    heading.textContent = titles[widget]; section.append(heading);
    const list = document.createElement("div");
    list.className = "dashboard-list";
    for (const game of widgetGames(widget, games, times, settings.limit)) {
      const button = document.createElement("button");
      button.type = "button"; button.className = "dashboard-game";
      if (game.image) {
        const image = document.createElement("img");
        image.src = convertFileSrc(game.image); image.alt = "";
        button.append(image);
      } else {
        const placeholder = document.createElement("span");
        placeholder.className = "dashboard-placeholder"; placeholder.textContent = "🎮";
        button.append(placeholder);
      }
      const text = document.createElement("span");
      const name = document.createElement("strong");
      name.textContent = game.name; text.append(name);
      const detail = document.createElement("small");
      detail.textContent = widget === "time" ? duration(times[game.id]) :
        widget === "recent" ? new Date(game.lastPlayed!).toLocaleDateString("fr-FR") : "Favori";
      text.append(detail); button.append(text);
      button.setAttribute("aria-label", `Lancer ${game.name}`);
      button.onclick = () => void launch(game);
      list.append(button);
    }
    if (!list.childElementCount) {
      const empty = document.createElement("p");
      empty.textContent = widget === "recent" ? "Aucun lancement enregistré." :
        widget === "favorites" ? "Ajoute des jeux à tes favoris." : "Aucun temps de jeu enregistré.";
      section.append(empty);
    } else section.append(list);
    container.append(section);
  }
}
