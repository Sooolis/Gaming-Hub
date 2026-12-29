import type { Game, GameStatus } from "./games";

export type Collection = { id: string; name: string };
export type SortOrder = "name" | "recent" | "time";
export type LibraryFilters = { status: string; store: string; collection: string; sort: SortOrder };

export const statusLabels: Record<GameStatus, string> = {
  backlog: "À jouer", playing: "En cours", completed: "Terminé",
  paused: "En pause", abandoned: "Abandonné",
};
const collectionKey = "gaming-hub.collections";
export const defaultFilters: LibraryFilters = { status: "", store: "", collection: "", sort: "name" };

export function getCollections(): Collection[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(collectionKey) || "[]");
    return Array.isArray(data) ? data.filter(c => c && typeof c.id === "string" && typeof c.name === "string") : [];
  } catch { return []; }
}

export function saveCollections(collections: Collection[]) {
  localStorage.setItem(collectionKey, JSON.stringify(collections));
}

export function gameStore(game: Game): string {
  if (game.store) return game.store;
  const uri = (game.launchUri || game.path).toLowerCase();
  if (uri.startsWith("steam://")) return "Steam";
  if (uri.startsWith("com.epicgames.launcher://")) return "Epic Games";
  if (uri.startsWith("riot://")) return "Riot Games";
  if (uri.startsWith("uplay://")) return "Ubisoft";
  if (uri.startsWith("battle://")) return "Battle.net";
  return "Manuel";
}

export function filterLibrary(games: Game[], filters: LibraryFilters, times: Record<string, number>): Game[] {
  return games.filter(game =>
    (!filters.status || (game.status || "backlog") === filters.status) &&
    (!filters.store || gameStore(game) === filters.store) &&
    (!filters.collection || game.collectionIds?.includes(filters.collection))
  ).sort((a, b) => {
    if (filters.sort === "recent") return (b.lastPlayed || 0) - (a.lastPlayed || 0) || a.name.localeCompare(b.name, "fr");
    if (filters.sort === "time") return (times[b.id] || 0) - (times[a.id] || 0) || a.name.localeCompare(b.name, "fr");
    return a.name.localeCompare(b.name, "fr", { sensitivity: "base" });
  });
}

function dialogWith(title: string): HTMLDialogElement {
  const dialog = document.createElement("dialog");
  dialog.className = "remove-dialog organization-dialog";
  const heading = document.createElement("h2");
  heading.textContent = title;
  dialog.append(heading);
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  document.body.append(dialog);
  return dialog;
}

function button(label: string, action: () => void, className = "scan-games-btn") {
  const element = document.createElement("button");
  element.type = "button";
  element.className = className;
  element.textContent = label;
  element.onclick = action;
  return element;
}

export function editOrganization(game: Game, save: () => Promise<void>) {
  const dialog = dialogWith("Organiser le jeu");
  const name = document.createElement("p");
  name.textContent = game.name;
  const label = document.createElement("label");
  label.textContent = "Statut ";
  const status = document.createElement("select");
  for (const [value, text] of Object.entries(statusLabels)) status.add(new Option(text, value));
  status.value = game.status || "backlog";
  label.append(status);
  dialog.append(name, label);
  const title = document.createElement("h3");
  title.textContent = "Collections";
  dialog.append(title);
  const choices = getCollections().map(collection => {
    const row = document.createElement("label");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = !!game.collectionIds?.includes(collection.id);
    row.append(input, document.createTextNode(collection.name));
    dialog.append(row);
    return { input, id: collection.id };
  });
  if (!choices.length) {
    const hint = document.createElement("p");
    hint.textContent = "Crée une collection dans l’onglet Collections.";
    dialog.append(hint);
  }
  const actions = document.createElement("div");
  actions.className = "dialog-actions";
  const saveButton = button("Enregistrer", () => void (async () => {
    const previous = { status: game.status, collectionIds: game.collectionIds };
    game.status = status.value as GameStatus;
    game.collectionIds = choices.filter(c => c.input.checked).map(c => c.id);
    saveButton.disabled = true;
    try { await save(); dialog.close(); }
    catch (error) {
      game.status = previous.status; game.collectionIds = previous.collectionIds;
      alert(String(error)); saveButton.disabled = false;
    }
  })());
  actions.append(button("Annuler", () => dialog.close()), saveButton);
  dialog.append(actions);
  dialog.showModal();
}

export function showCollections(
  container: HTMLElement, games: Game[], save: () => Promise<void>, open: (id: string) => void,
) {
  function draw() {
    container.replaceChildren();
    const form = document.createElement("form");
    form.className = "collection-create";
    const input = document.createElement("input");
    input.placeholder = "Nom de la collection";
    input.maxLength = 60;
    input.required = true;
    const submit = document.createElement("button");
    submit.className = "add-game-btn";
    submit.textContent = "Créer";
    form.append(input, submit);
    const message = document.createElement("p");
    message.setAttribute("role", "status");
    form.onsubmit = event => {
      event.preventDefault();
      const name = input.value.trim();
      const collections = getCollections();
      if (!name || collections.some(c => c.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
        message.textContent = "Choisis un nom unique."; return;
      }
      saveCollections([...collections, { id: crypto.randomUUID(), name }]);
      draw();
    };
    container.append(form, message);
    const collections = getCollections();
    if (!collections.length) {
      const empty = document.createElement("p");
      empty.textContent = "Crée une collection pour regrouper tes jeux.";
      container.append(empty);
    }
    for (const collection of collections) {
      const card = document.createElement("div");
      card.className = "settings-card collection-card";
      const title = document.createElement("h3");
      title.textContent = collection.name;
      const count = document.createElement("p");
      const size = games.filter(g => g.collectionIds?.includes(collection.id)).length;
      count.textContent = `${size} jeu${size > 1 ? "x" : ""}`;
      const actions = document.createElement("div");
      actions.className = "settings-actions";
      actions.append(
        button("Ouvrir", () => open(collection.id)),
        button("Renommer", () => {
          const dialog = dialogWith("Renommer la collection");
          const field = document.createElement("input");
          field.value = collection.name; field.maxLength = 60;
          const error = document.createElement("p");
          const confirm = button("Enregistrer", () => {
            const name = field.value.trim();
            const all = getCollections();
            if (!name || all.some(c => c.id !== collection.id && c.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
              error.textContent = "Choisis un nom unique."; return;
            }
            saveCollections(all.map(c => c.id === collection.id ? { ...c, name } : c));
            dialog.close(); draw();
          });
          const actions = document.createElement("div");
          actions.className = "dialog-actions";
          actions.append(button("Annuler", () => dialog.close()), confirm);
          dialog.append(field, error, actions); dialog.showModal(); field.focus();
        }),
        button("Supprimer", () => {
          const dialog = dialogWith("Supprimer la collection ?");
          const description = document.createElement("p");
          description.textContent = "Les jeux resteront dans la bibliothèque.";
          const confirm = button("Supprimer", () => void (async () => {
            const previous = games.map(g => g.collectionIds);
            games.forEach(g => { g.collectionIds = g.collectionIds?.filter(id => id !== collection.id); });
            try {
              await save();
              saveCollections(getCollections().filter(c => c.id !== collection.id));
              dialog.close(); draw();
            } catch (error) {
              games.forEach((g, i) => { g.collectionIds = previous[i]; });
              alert(String(error));
            }
          })(), "remove-game-button");
          dialog.append(description, button("Annuler", () => dialog.close()), confirm); dialog.showModal();
        }),
      );
      card.append(title, count, actions);
      container.append(card);
    }
  }
  draw();
}

export function showRandomGame(candidates: Game[], launch: (game: Game) => Promise<void>) {
  if (!candidates.length) return;
  const dialog = dialogWith("Choisir un jeu au hasard");
  const name = document.createElement("p");
  let selected: Game | undefined;
  const pick = () => {
    const pool = candidates.length > 1 && selected ? candidates.filter(g => g.id !== selected!.id) : candidates;
    selected = pool[Math.floor(Math.random() * pool.length)];
    name.textContent = selected.name;
  };
  pick();
  const actions = document.createElement("div");
  actions.className = "dialog-actions";
  actions.append(button("Relancer le tirage", pick), button("Jouer", () => {
    if (selected) { dialog.close(); void launch(selected); }
  }));
  dialog.append(name, actions); dialog.showModal();
}
