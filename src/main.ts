import "./styles.css";
import { open } from "@tauri-apps/plugin-dialog";
import { getHiddenGames, setHiddenGames, isHiddenGame } from "./services/hiddenGames";
import {
  getGames,
  saveGames,
  launchGame,
  getPlayTimes,
  saveGameCover,
  type Game,
} from "./services/games";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { findGameCover, gameNameCandidates } from "./services/covers";
import { sameGame, mergeDuplicateGames } from "./services/gameIdentity";
import { showStatistics } from "./services/statistics";
import { applyPreferences, getPreferences, mountPreferences, mountDesktopSettings, mountBackup } from "./services/preferences";
import { initializeUpdates, mountUpdateSettings } from "./services/appUpdates";
import { renderDashboard } from "./services/dashboard";
import {
  defaultFilters, filterLibrary, gameStore, getCollections, statusLabels,
  editOrganization, showCollections, showRandomGame, type LibraryFilters,
} from "./services/libraryOrganization";
let games: Game[] = [];

function confirmRemoval(name: string): Promise<boolean> {
  return new Promise(resolve => {
    const dialog = document.createElement("dialog");
    dialog.className = "remove-dialog";
    dialog.innerHTML = `
      <form method="dialog">
        <h2>Retirer un jeu</h2>
        <p></p>
        <div class="dialog-actions">
          <button value="cancel">Annuler</button>
          <button class="remove-game-button" value="remove">Retirer</button>
        </div>
      </form>`;
    dialog.querySelector("p")!.textContent =
      `Retirer « ${name} » de Gaming Hub ? Les fichiers resteront sur le disque.`;
    dialog.addEventListener("close", () => {
      const confirmed = dialog.returnValue === "remove";
      dialog.remove();
      resolve(confirmed);
    }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
  });
}

const app = document.querySelector<HTMLDivElement>("#app");

async function init() {
  if (!app) return;
  games = await getGames();
  const uniqueGames = mergeDuplicateGames(games);
  if (uniqueGames.length !== games.length) {
    games = uniqueGames;
    try {
      await saveGames(games);
    } catch (error) {
      console.error("Impossible de sauvegarder la fusion des doublons :", error);
    }
  }
  app.innerHTML = `
    <div class="app">
      <aside class="sidebar">
        <div class="logo">G<span>H</span></div>

        <div class="nav-section">
          <p class="nav-title">BIBLIOTHÈQUE</p>
          <button class="nav-item active" data-page="library">
  ▦ <span>Mes jeux</span>
</button>

<button class="nav-item" data-page="recent">
  ◷ <span>Récemment joués</span>
</button>

<button class="nav-item" data-page="favorites">
  ★ <span>Favoris</span>
</button>
<button class="nav-item" data-page="collections">
  ▦ <span>Collections</span>
</button>
<button class="nav-item" data-page="statistics">
  ▥ <span>Statistiques</span>
</button>
        </div>

        <div class="sidebar-bottom">
          <button id="app-update" class="scan-games-btn" type="button" hidden>Mise à jour disponible</button>
          <button class="nav-item" data-page="settings">
  ⚙ <span>Paramètres</span>
</button>
          <p class="version">GAMING HUB · 0.5.0</p>
        </div>
      </aside>

      <main class="content">
        <header class="topbar">
          <div>
            <p class="eyebrow">TA COLLECTION</p>
            <h1>Ma bibliothèque</h1>
          </div>
          <input id="search" type="search" placeholder="Rechercher un jeu..." />
        <button id="add-game" class="add-game-btn">
  + Ajouter un jeu
</button>
          </header>

        <section class="welcome">
          <div>
            <p class="eyebrow">BIENVENUE SUR GAMING HUB</p>
            <h2>Tous tes jeux,<br />au même endroit.</h2>
            <p class="welcome-text">Retrouve toute ta collection en un seul endroit.</p>
          </div>
          <div class="welcome-icon">🎮</div>
        </section>

        <section id="dashboard" class="dashboard" aria-label="Accès rapide"></section>
        <section class="games-section">
          <div class="section-heading">
            <h2>Mes jeux</h2>
            <span id="game-count">${games.length} jeux</span>
            <button id="scan-games" class="scan-games-btn" type="button">Détecter les jeux</button>
          </div>
          <p id="scan-status" class="scan-status" role="status"></p>
          <div class="library-tools" id="library-tools">
            <label>Trier <select id="sort-filter"><option value="name">Nom</option><option value="recent">Dernier lancement</option><option value="time">Temps de jeu</option></select></label>
            <label>Statut <select id="status-filter"></select></label>
            <label>Plateforme <select id="store-filter"></select></label>
            <label>Collection <select id="collection-filter"></select></label>
            <button id="random-game" class="scan-games-btn" type="button">🎲 Au hasard</button>
            <button id="reset-filters" class="scan-games-btn" type="button">Effacer les filtres</button>
          </div>
          <div class="games-grid" id="games-grid">
  ${
    games.length === 0
      ? `<p class="empty-library">Ta bibliothèque est vide. Ajoute ton premier jeu !</p>`
      : games
          .map(
            (game) => `
            <article class="game-card">
              <div class="game-cover">
                <div class="game-overlay"><span>▶</span></div>
              </div>
              <h3>${game.name}</h3>
              <p>${game.path}</p>
            </article>
          `,
          )
          .join("")
  }
</div>
        </section>
      </main>
    </div>
  `;

  const search = document.querySelector<HTMLInputElement>("#search");
  const grid = document.querySelector<HTMLDivElement>("#games-grid");
  const count = document.querySelector<HTMLSpanElement>("#game-count");
  const addButton = document.querySelector<HTMLButtonElement>("#add-game");
  applyPreferences();
  void initializeUpdates();
  matchMedia("(prefers-color-scheme: light)").addEventListener("change", applyPreferences);
  let currentPage = "library";
  let filters: LibraryFilters = { ...defaultFilters };
  let playTimes: Record<string, number> = {};
  let updateIds = new Set<string>();

  let checkingSteamUpdates = false;
  let lastSteamCheck = 0;
  async function refreshUpdates() {
    if (checkingSteamUpdates) return;
    checkingSteamUpdates = true;
    lastSteamCheck = Date.now();
    try {
      const ids = await invoke<string[]>("get_steam_updates", {
        games: games.map(({ id, path, launchUri }) => ({ id, path, launchUri })),
      });
      const next = new Set(ids);
      if (JSON.stringify([...next].sort()) !== JSON.stringify([...updateIds].sort())) {
        updateIds = next;
        renderGames();
      }
      const settings = await invoke<{ notifyUpdates: boolean }>("get_desktop_settings");
      const seen = new Set<string>(JSON.parse(localStorage.getItem("gaming-hub.update-notices") || "[]"));
      if (settings.notifyUpdates) {
        const fresh = ids.filter(id => !seen.has(id));
        if (fresh.length) {
          const names = fresh.map(id => games.find(game => game.id === id)?.name || "Jeu").join(", ");
          const notice = document.createElement("div");
          notice.className = "hub-notice";
          notice.setAttribute("role", "status");
          notice.textContent = `Mise à jour Steam disponible : ${names}`;
          document.body.append(notice);
          window.setTimeout(() => notice.remove(), 8000);
        }
        localStorage.setItem("gaming-hub.update-notices", JSON.stringify(ids));
      }
    } catch (error) {
      console.error("Vérification des mises à jour indisponible :", error);
    } finally { checkingSteamUpdates = false; }
  }

  function formatPlayTime(seconds: number): string {
    const minutes = Math.floor(seconds / 60);
    if (minutes < 1) return "moins d’une minute";
    const hours = Math.floor(minutes / 60);
    const remainder = minutes % 60;
    return hours ? `${hours} h ${String(remainder).padStart(2, "0")} min` : `${minutes} min`;
  }

  const tools = document.querySelector<HTMLElement>("#library-tools")!;
  const dashboard = document.querySelector<HTMLElement>("#dashboard")!;
  const welcome = document.querySelector<HTMLElement>(".welcome")!;
  const sortFilter = tools.querySelector<HTMLSelectElement>("#sort-filter")!;
  const statusFilter = tools.querySelector<HTMLSelectElement>("#status-filter")!;
  const storeFilter = tools.querySelector<HTMLSelectElement>("#store-filter")!;
  const collectionFilter = tools.querySelector<HTMLSelectElement>("#collection-filter")!;

  function syncFilters() {
    const options = (select: HTMLSelectElement, values: [string, string][], value: string) => {
      select.replaceChildren(...values.map(([id, name]) => new Option(name, id)));
      select.value = values.some(([id]) => id === value) ? value : "";
    };
    options(statusFilter, [["", "Tous"], ...Object.entries(statusLabels)], filters.status);
    options(storeFilter, [["", "Toutes"], ...[...new Set(games.map(gameStore))].sort().map(s => [s, s] as [string, string])], filters.store);
    options(collectionFilter, [["", "Toutes"], ...getCollections().map(c => [c.id, c.name] as [string, string])], filters.collection);
    if (!storeFilter.value) filters.store = "";
    if (!collectionFilter.value) filters.collection = "";
    sortFilter.value = filters.sort;
  }

  function visibleGames(): Game[] {
    const query = search?.value.trim().toLocaleLowerCase() || "";
    return filterLibrary(games, filters, playTimes).filter(game =>
      (currentPage !== "favorites" || game.favorite) &&
      (currentPage !== "recent" || game.lastPlayed != null) &&
      game.name.toLocaleLowerCase().includes(query)
    );
  }

  async function launchAndRecord(game: Game) {
    try { await launchGame(game); }
    catch (error) {
      console.error("Erreur de lancement :", error);
      alert(`Impossible de lancer ${game.name} : ${error}`);
      return;
    }
    game.lastPlayed = Date.now();
    try { await saveGames(games); renderGames(); }
    catch (error) {
      console.error(error);
      alert("Le jeu a été lancé, mais la date n’a pas pu être enregistrée.");
    }
  }

  sortFilter.onchange = () => { filters.sort = sortFilter.value as LibraryFilters["sort"]; renderGames(); };
  statusFilter.onchange = () => { filters.status = statusFilter.value; renderGames(); };
  storeFilter.onchange = () => { filters.store = storeFilter.value; renderGames(); };
  collectionFilter.onchange = () => { filters.collection = collectionFilter.value; renderGames(); };
  tools.querySelector<HTMLButtonElement>("#reset-filters")!.onclick = () => {
    filters = { ...defaultFilters };
    if (search) search.value = "";
    renderGames();
  };
  tools.querySelector<HTMLButtonElement>("#random-game")!.onclick = () =>
    showRandomGame(visibleGames(), launchAndRecord);

  function renderGames() {
    if (!grid || !count) return;

    const query = search?.value.trim().toLocaleLowerCase() || "";
    dashboard.hidden = currentPage !== "library" || !!query;
    if (!dashboard.hidden) renderDashboard(dashboard, games, playTimes, launchAndRecord, renderGames);
    syncFilters();
    const visible = visibleGames();
    tools.querySelector<HTMLButtonElement>("#random-game")!.disabled = !visible.length;
    count.textContent = `${visible.length} jeu${visible.length > 1 ? "x" : ""}`;

    if (visible.length === 0) {
      const empty = query || filters.status || filters.store || filters.collection ? "Aucun jeu trouvé avec ces filtres." :
        currentPage === "favorites" ? "Aucun favori pour le moment." :
        currentPage === "recent" ? "Aucun jeu lancé depuis Gaming Hub pour le moment." :
        "Ta bibliothèque est vide. Ajoute ton premier jeu !";
      grid.innerHTML = `
      <p class="empty-library">
        ${empty}
      </p>
    `;
      return;
    }

    grid.innerHTML = visible
      .map(
        (game) => `
    <article class="game-card">
      <div class="game-cover">
  ${
    game.image
      ? `<img src="${convertFileSrc(game.image)}" alt="${game.name}" loading="lazy" decoding="async" />`
      : `<div class="game-placeholder">🎮</div>`
  }

  <button
    class="cover-button"
    data-id="${game.id}"
    type="button"
    title="Changer la jaquette"
  >
    <span>✎</span>
  </button>

  <div class="game-overlay">
    <button
      class="launch-button"
      data-id="${game.id}"
      type="button"
      title="Lancer le jeu"
    >
      ▶
    </button>
  </div>
</div>

      <div class="game-info">
        <h3>${game.name}</h3>
        <button
          class="favorite-button"
          data-id="${game.id}"
          type="button"
          title="${game.favorite ? "Retirer des favoris" : "Ajouter aux favoris"}"
          aria-pressed="${game.favorite}"
        >
          ${game.favorite ? "★" : "☆"}
        </button>
      </div>

      <p>${game.path}</p>
      <span class="game-status-badge">${statusLabels[game.status || "backlog"] || "À jouer"}</span>
      ${updateIds.has(game.id) ? '<span class="update-badge">Mise à jour Steam disponible</span>' : ""}
      <p data-playtime-id="${game.id}" ${playTimes[game.id] ? "" : "hidden"}>${playTimes[game.id] ? `Temps de jeu : ${formatPlayTime(playTimes[game.id])}` : ""}</p>
      ${currentPage === "recent" && game.lastPlayed ? `<p>Dernier lancement : ${new Date(game.lastPlayed).toLocaleString("fr-FR")}</p>` : ""}
      <div class="game-actions">
        <button class="organize-button" data-id="${game.id}" type="button">Organiser</button>
        <button class="remove-game-button" data-id="${game.id}" type="button">Retirer</button>
      </div>
    </article>
  `,
      )
      .join("");

    // Gestion centralisée des clics
    grid.onclick = async (event) => {
      const target = event.target;

      if (!(target instanceof Element)) return;

      const organize = target.closest<HTMLButtonElement>(".organize-button");
      if (organize) {
        const game = games.find(item => item.id === organize.dataset.id);
        if (game) editOrganization(game, async () => { await saveGames(games); renderGames(); });
        return;
      }

      const removeButton = target.closest<HTMLButtonElement>(".remove-game-button");
      if (removeButton) {
        const game = games.find(item => item.id === removeButton.dataset.id);
        if (!game) return;
        const confirmed = await confirmRemoval(game.name);
        if (!confirmed) return;
        const previousGames = games;
        const previousHidden = getHiddenGames();
        try {
          setHiddenGames([...previousHidden, { name: game.name, path: game.path, launchUri: game.launchUri }]);
          games = games.filter(item => item.id !== game.id);
          await saveGames(games);
          renderGames();
        } catch (error) {
          games = previousGames;
          setHiddenGames(previousHidden);
          console.error(error);
          alert("Impossible de retirer le jeu.");
        }
        return;
      }

      // Changement de jaquette
      const coverButton = target.closest<HTMLButtonElement>(".cover-button");

      if (coverButton) {
        const game = games.find((item) => item.id === coverButton.dataset.id);

        if (!game) return;

        try {
          const selectedImage = await open({
            multiple: false,
            filters: [
              {
                name: "Images",
                extensions: ["png", "jpg", "jpeg", "webp"],
              },
            ],
          });

          if (!selectedImage || Array.isArray(selectedImage)) return;

          const savedImage = await saveGameCover(selectedImage, game.id);

          game.image = savedImage;

          await saveGames(games);

          renderGames();
        } catch (error) {
          console.error("Erreur lors du changement de jaquette :", error);
          alert("Impossible de modifier la jaquette.");
        }

        return;
      }

      // Lancement du jeu
      const launchButton = target.closest<HTMLButtonElement>(".launch-button");

      if (launchButton) {
        const game = games.find((item) => item.id === launchButton.dataset.id);

        if (!game) return;

        await launchAndRecord(game);

        return;
      }

      // Gestion des favoris
      const favoriteButton =
        target.closest<HTMLButtonElement>(".favorite-button");

      if (favoriteButton) {
        const game = games.find(
          (item) => item.id === favoriteButton.dataset.id,
        );

        if (!game) return;

        game.favorite = !game.favorite;

        try {
          await saveGames(games);
          renderGames();
        } catch (error) {
          game.favorite = !game.favorite;
          alert("Impossible de sauvegarder le favori.");
          console.error(error);
        }
      }
    };
  }
  renderGames();
  let refreshingTimes = false;
  async function refreshPlayTimes() {
    if (refreshingTimes) return;
    refreshingTimes = true;
    try {
      const next = await getPlayTimes();
      if (JSON.stringify(next) !== JSON.stringify(playTimes)) {
        playTimes = next;
        if (filters.sort === "time") {
          renderGames();
        } else {
          grid?.querySelectorAll<HTMLElement>("[data-playtime-id]").forEach(row => {
            const seconds = playTimes[row.dataset.playtimeId || ""] || 0;
            row.hidden = !seconds;
            row.textContent = seconds ? `Temps de jeu : ${formatPlayTime(seconds)}` : "";
          });
          if (!dashboard.hidden) renderDashboard(dashboard, games, playTimes, launchAndRecord, renderGames);
        }
      }
    } catch (error) {
      console.error("Temps de jeu indisponible :", error);
    } finally { refreshingTimes = false; }
  }
  void listen("playtime-changed", () => {
    if (!document.hidden) {
      void refreshPlayTimes();
      window.dispatchEvent(new Event("playtime-changed"));
    }
  }).catch(console.error);
  void refreshPlayTimes();

  // Complète aussi les jeux déjà présents, sans remplacer les jaquettes choisies.
  let fillingCovers = false;
  async function fillMissingCovers() {
    if (fillingCovers) return;
    fillingCovers = true;
    try {
      const pending = games.filter(game => !game.image);
      for (let index = 0; index < pending.length; index += 3) {
        const batch = pending.slice(index, index + 3);
        const results = await Promise.all(batch.map(async game => {
        try {
          const candidates = /:\/\//.test(game.path) ? [] : gameNameCandidates(game.path);
          const image = await findGameCover([...new Set([game.name, ...candidates])], game.launchUri, game.path);
          return { game, image };
        } catch (error) {
          console.error("Récupération de la jaquette impossible :", game.name, error);
          return { game, image: null };
        }
        }));
        let changed = false;
        for (const { game, image } of results) {
          if (image && games.includes(game) && !game.image) {
            game.image = image;
            changed = true;
          }
        }
        if (changed) { await saveGames(games); renderGames(); }
      }
    } catch (error) {
      console.error("Récupération des jaquettes interrompue :", error);
    } finally { fillingCovers = false; }
  }
  let scanning = false;
  async function scanInstalledGames() {
    if (scanning) return;
    scanning = true;
    const button = document.querySelector<HTMLButtonElement>("#scan-games");
    const status = document.querySelector<HTMLElement>("#scan-status");
    if (button) button.disabled = true;
    if (status) status.textContent = "Détection des jeux installés…";
    try {
      const installed = await invoke<{
        name: string; path: string; store: string; launchUri?: string | null;
      }[]>("discover_games");
      const additions: Game[] = [];
      let updated = false;
      for (const item of installed) {
        if (isHiddenGame(item)) continue;
        // Convert older Steam entries while retaining their launch links and metadata.
        if (item.launchUri) {
          const existing = games.find(game =>
            game.path.toLowerCase() === item.launchUri!.toLowerCase() ||
            game.launchUri?.toLowerCase() === item.launchUri!.toLowerCase()
          );
          if (existing) {
            if (existing.path !== item.path || existing.launchUri !== item.launchUri || existing.store !== item.store) {
              existing.path = item.path;
              existing.launchUri = item.launchUri;
              existing.store = item.store;
              updated = true;
            }
            continue;
          }
        }
        const duplicate = [...games, ...additions].find(game => sameGame(game, item));
        if (duplicate) {
          if (!duplicate.store) { duplicate.store = item.store; updated = true; }
          continue;
        }
        additions.push({
          id: crypto.randomUUID(), name: item.name, path: item.path,
          launchUri: item.launchUri ?? null,
          store: item.store,
          favorite: false, lastPlayed: null, image: null,
        });
      }
      if (additions.length || updated) {
        games.push(...additions);
        try {
          await saveGames(games);
        } catch (error) {
          games = games.filter(game => !additions.includes(game));
          throw error;
        }
        renderGames();
      }
      if (status) {
        const counts = new Map<string, number>();
        for (const item of installed) counts.set(item.store, (counts.get(item.store) || 0) + 1);
        const summary = [...counts].map(([store, count]) => `${store} : ${count}`).join(" · ");
        status.textContent = `${additions.length} jeu(x) ajouté(s). ${summary || "Aucune installation reconnue."}`;
      }
      void refreshUpdates();
      await fillMissingCovers();
    } catch (error) {
      console.error("Détection impossible :", error);
      if (status) status.textContent = "La détection a échoué. Tu peux réessayer.";
    } finally {
      scanning = false;
      if (button) button.disabled = false;
    }
  }
  document.querySelector("#scan-games")?.addEventListener("click", () => void scanInstalledGames());
  if (getPreferences().autoDiscover) void scanInstalledGames();
  else { void fillMissingCovers(); void refreshUpdates(); }
  const steamCheckInterval = 15 * 60 * 1000;
  const checkSteamIfDue = () => {
    if (!document.hidden && Date.now() - lastSteamCheck >= steamCheckInterval) void refreshUpdates();
  };
  window.setInterval(checkSteamIfDue, steamCheckInterval);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    void refreshPlayTimes();
    window.dispatchEvent(new Event("playtime-changed"));
    checkSteamIfDue();
  });
  window.addEventListener("desktop-settings-changed", () => void refreshUpdates());

  const navButtons = document.querySelectorAll<HTMLButtonElement>(".nav-item");
  let libraryContent: DocumentFragment | null = null;
  let statisticsController: AbortController | null = null;

  navButtons.forEach((button) => {
    button.addEventListener("click", () => {
      statisticsController?.abort();
      statisticsController = null;
      const page = button.dataset.page;
      currentPage = page || "library";
      dashboard.hidden = currentPage !== "library" || !!search?.value.trim();
      welcome.hidden = currentPage !== "library";
      const section = document.querySelector<HTMLElement>(".games-section");
      if (section && libraryContent) {
        section.replaceChildren(libraryContent);
        libraryContent = null;
      }

      navButtons.forEach((btn) => btn.classList.remove("active"));
      button.classList.add("active");

      if (page === "library") {
        document.querySelector(".games-section h2")!.textContent = "Mes jeux";
      }

      if (page === "recent") {
        document.querySelector(".games-section h2")!.textContent =
          "Récemment joués";
      }

      if (page === "favorites") {
        document.querySelector(".games-section h2")!.textContent = "Favoris";
      }

      if (page === "settings") {
        if (!section) return;

        libraryContent = document.createDocumentFragment();
        while (section.firstChild) libraryContent.append(section.firstChild);
        section.innerHTML = `
    <div class="section-heading">
      <h2>Paramètres</h2>
    </div>

    <div class="settings-card">
      <h3>Jeux retirés</h3>
      <p>Autorise à nouveau la détection des jeux retirés de la bibliothèque.</p>
      <button id="restore-hidden" class="add-game-btn" type="button">Réautoriser la détection</button>
      <p id="restore-status" role="status"></p>
    </div>
  `;

        mountPreferences(section);
        void mountDesktopSettings(section);
        mountBackup(section);
        mountUpdateSettings(section);

        document.querySelector("#restore-hidden")?.addEventListener("click", () => {
          setHiddenGames([]);
          const status = document.querySelector("#restore-status");
          if (status) status.textContent = "Les jeux retirés seront détectés au prochain démarrage.";
        });

      }
      if (page === "statistics" && section) {
        libraryContent = document.createDocumentFragment();
        while (section.firstChild) libraryContent.append(section.firstChild);
        section.innerHTML = '<div class="section-heading"><h2>Statistiques</h2></div><div id="statistics-panel">Chargement…</div>';
        statisticsController = new AbortController();
        void showStatistics(section.querySelector<HTMLElement>("#statistics-panel")!, games, statisticsController.signal);
      }
      if (page === "collections" && section) {
        libraryContent = document.createDocumentFragment();
        while (section.firstChild) libraryContent.append(section.firstChild);
        section.innerHTML = '<div class="section-heading"><h2>Collections</h2></div><div id="collections-panel"></div>';
        showCollections(section.querySelector<HTMLElement>("#collections-panel")!, games, () => saveGames(games), id => {
          filters = { ...defaultFilters, collection: id };
          if (search) search.value = "";
          document.querySelector<HTMLButtonElement>('[data-page="library"]')?.click();
          renderGames();
        });
      }
      if (page === "recent") {
        filters.sort = "recent";
      }
      if (page !== "settings" && page !== "statistics" && page !== "collections") {
        const scanButton = document.querySelector<HTMLElement>("#scan-games");
        const scanStatus = document.querySelector<HTMLElement>("#scan-status");
        if (scanButton) scanButton.hidden = page !== "library";
        if (scanStatus) scanStatus.hidden = page !== "library";
        renderGames();
      }
    });
  });

  addButton?.addEventListener("click", async () => {
    try {
      const selectedFile = await open({
        multiple: false,
        filters: [
          {
            name: "Jeux Windows",
            extensions: ["exe"],
          },
        ],
      });

      if (!selectedFile || Array.isArray(selectedFile)) return;

      const candidates = gameNameCandidates(selectedFile);
      const gameName = candidates[0] || "Nouveau jeu";

      if (games.some(game => sameGame(game, { name: gameName, path: selectedFile }))) {
        alert("Ce jeu est déjà dans ta bibliothèque.");
        return;
      }

      const newGame: Game = {
        id: crypto.randomUUID(),
        name: gameName,
        path: selectedFile,
        favorite: false,
        lastPlayed: null,
        image: null,
      };

      try {
        newGame.image = await findGameCover(candidates, null, selectedFile);
      } catch (error) {
        console.error("Erreur de récupération de la jaquette :", error);
      }
      if (games.some(game => sameGame(game, newGame))) {
        alert("Ce jeu est déjà dans ta bibliothèque.");
        return;
      }
      games.push(newGame);

      await saveGames(games);
      renderGames();

      alert(`${newGame.name} a été ajouté à Gaming Hub !`);
    } catch (error) {
      console.error("Erreur lors de l'ajout du jeu :", error);
      alert("Impossible d'ajouter le jeu.");
    }
  });

  let searchTimer: number | undefined;
  search?.addEventListener("input", () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(renderGames, 120);
  });
}

init();


