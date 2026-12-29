import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { saveGameCover } from "./games";
import { getHiddenGames, setHiddenGames } from "./hiddenGames";
import { getCollections, saveCollections } from "./libraryOrganization";
import { getDashboardSettings, normalizeDashboard, saveDashboardSettings } from "./dashboard";

type Theme = "dark" | "light" | "system";
export type Preferences = {
  theme: Theme;
  accent: string;
  compact: boolean;
  banner: string | null;
  autoDiscover: boolean;
  updateRepository: string;
};
type DesktopSettings = { closeToTray: boolean; startWithWindows: boolean; notifyUpdates: boolean };
const key = "gaming-hub.preferences";
const defaults: Preferences = { theme: "dark", accent: "#8b70ff", compact: false, banner: null, autoDiscover: false, updateRepository: "" };

export function getPreferences(): Preferences {
  try { return { ...defaults, ...JSON.parse(localStorage.getItem(key) || "{}") }; }
  catch { return { ...defaults }; }
}

export function savePreferences(value: Preferences) {
  localStorage.setItem(key, JSON.stringify(value));
  applyPreferences();
}

export function applyPreferences() {
  const prefs = getPreferences();
  const light = prefs.theme === "light" ||
    (prefs.theme === "system" && matchMedia("(prefers-color-scheme: light)").matches);
  document.documentElement.dataset.theme = light ? "light" : "dark";
  document.documentElement.classList.toggle("compact-library", prefs.compact);
  document.documentElement.style.setProperty("--accent", prefs.accent);
  const banner = document.querySelector<HTMLElement>(".welcome");
  if (banner) {
    banner.style.backgroundImage = prefs.banner ? `linear-gradient(90deg, #171622e8, #17162245), url("${convertFileSrc(prefs.banner)}")` : "";
    banner.classList.toggle("custom-banner", !!prefs.banner);
  }
}

export function mountPreferences(container: HTMLElement) {
  const prefs = getPreferences();
  const section = document.createElement("div");
  section.className = "settings-card preferences-card";
  section.innerHTML = `
    <h3>Apparence</h3>
    <label>Thème <select id="theme-choice"><option value="dark">Sombre</option><option value="light">Clair</option><option value="system">Système</option></select></label>
    <label>Couleur principale <input id="accent-choice" type="color" /></label>
    <label><input id="compact-choice" type="checkbox" /> Bibliothèque compacte</label>
    <label><input id="auto-discover" type="checkbox" /> Détecter mes jeux au démarrage</label>
    <div class="settings-actions">
      <button id="banner-choice" class="scan-games-btn">Choisir une bannière</button>
      <button id="banner-reset" class="scan-games-btn">Retirer la bannière</button>
      <button id="fullscreen-choice" class="scan-games-btn">Plein écran</button>
      <button id="appearance-reset" class="scan-games-btn">Réinitialiser</button>
    </div>
    <p class="preference-status" role="status"></p>`;
  const heading = container.querySelector(".section-heading");
  if (heading) heading.after(section);
  else container.prepend(section);
  const theme = section.querySelector<HTMLSelectElement>("#theme-choice")!;
  const accent = section.querySelector<HTMLInputElement>("#accent-choice")!;
  const compact = section.querySelector<HTMLInputElement>("#compact-choice")!;
  const autoDiscover = section.querySelector<HTMLInputElement>("#auto-discover")!;
  const status = section.querySelector<HTMLElement>(".preference-status")!;
  theme.value = prefs.theme;
  accent.value = prefs.accent;
  compact.checked = prefs.compact;
  autoDiscover.checked = prefs.autoDiscover;
  const save = () => savePreferences({ ...getPreferences(), theme: theme.value as Theme, accent: accent.value, compact: compact.checked, autoDiscover: autoDiscover.checked });
  theme.onchange = save;
  accent.oninput = save;
  compact.onchange = save;
  autoDiscover.onchange = save;
  section.querySelector<HTMLButtonElement>("#banner-choice")!.onclick = async () => {
    try {
      const file = await open({ multiple: false, filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] }] });
      if (!file || Array.isArray(file)) return;
      const banner = await saveGameCover(file, "hub-banner");
      savePreferences({ ...getPreferences(), banner });
      status.textContent = "Bannière enregistrée.";
    } catch { status.textContent = "Impossible de changer la bannière."; }
  };
  section.querySelector<HTMLButtonElement>("#banner-reset")!.onclick = () => savePreferences({ ...getPreferences(), banner: null });
  section.querySelector<HTMLButtonElement>("#appearance-reset")!.onclick = () => {
    savePreferences({ ...defaults });
    theme.value = defaults.theme; accent.value = defaults.accent; compact.checked = defaults.compact; autoDiscover.checked = defaults.autoDiscover;
  };
  section.querySelector<HTMLButtonElement>("#fullscreen-choice")!.onclick = async () => {
    try {
      const fullscreen = await invoke<boolean>("toggle_fullscreen");
      status.textContent = fullscreen ? "Plein écran activé." : "Plein écran désactivé.";
    } catch { status.textContent = "Le plein écran est indisponible dans cette fenêtre."; }
  };
}

export async function mountDesktopSettings(container: HTMLElement) {
  const section = document.createElement("div");
  section.className = "settings-card";
  section.innerHTML = `
    <h3>Utilisation</h3>
    <label><input type="checkbox" id="start-windows" /> Démarrer avec Windows</label>
    <label><input type="checkbox" id="close-tray" /> Réduire dans la zone de notification à la fermeture</label>
    <label><input type="checkbox" id="notify-updates" /> Signaler les mises à jour Steam dans Gaming Hub</label>
    <p class="preference-status" role="status"></p>`;
  container.append(section);
  const status = section.querySelector<HTMLElement>(".preference-status")!;
  const inputs = [
    section.querySelector<HTMLInputElement>("#start-windows")!,
    section.querySelector<HTMLInputElement>("#close-tray")!,
    section.querySelector<HTMLInputElement>("#notify-updates")!,
  ];
  try {
    let settings = await invoke<DesktopSettings>("get_desktop_settings");
    const sync = () => { inputs[0].checked = settings.startWithWindows; inputs[1].checked = settings.closeToTray; inputs[2].checked = settings.notifyUpdates; };
    sync();
    inputs.forEach(input => input.onchange = async () => {
      const next = { startWithWindows: inputs[0].checked, closeToTray: inputs[1].checked, notifyUpdates: inputs[2].checked };
      try {
        await invoke("save_desktop_settings", { settings: next });
        settings = next;
        window.dispatchEvent(new Event("desktop-settings-changed"));
        status.textContent = "Réglages enregistrés.";
      } catch (error) { sync(); status.textContent = String(error); }
    });
  } catch (error) { status.textContent = String(error); }
}

function confirmRestore(): Promise<boolean> {
  return new Promise(resolve => {
    const dialog = document.createElement("dialog");
    dialog.className = "remove-dialog";
    dialog.innerHTML = `<form method="dialog"><h2>Restaurer une sauvegarde</h2>
      <p>La bibliothèque, les statistiques et les réglages seront remplacés. Le démarrage avec Windows peut aussi changer.</p>
      <div class="dialog-actions"><button value="cancel">Annuler</button><button value="restore">Continuer</button></div></form>`;
    dialog.addEventListener("close", () => { const yes = dialog.returnValue === "restore"; dialog.remove(); resolve(yes); }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
  });
}

export function mountBackup(container: HTMLElement) {
  const section = document.createElement("div");
  section.className = "settings-card";
  section.innerHTML = `<h3>Sauvegarde et restauration</h3>
    <p>Exporte la bibliothèque, les jaquettes, les sessions et les préférences. Les identifiants IGDB restent sur ce PC.</p>
    <div class="settings-actions"><button class="scan-games-btn" id="export-backup">Exporter</button>
    <button class="scan-games-btn" id="import-backup">Restaurer</button></div>
    <p role="status" class="preference-status"></p>`;
  container.append(section);
  const status = section.querySelector<HTMLElement>(".preference-status")!;
  section.querySelector<HTMLButtonElement>("#export-backup")!.onclick = async () => {
    try {
      const saved = await invoke<boolean>("export_backup", { preferences: { appearance: getPreferences(), hidden: getHiddenGames(), collections: getCollections(), dashboard: getDashboardSettings() } });
      status.textContent = saved ? "Sauvegarde exportée." : "Export annulé.";
    } catch (error) { status.textContent = String(error); }
  };
  section.querySelector<HTMLButtonElement>("#import-backup")!.onclick = async () => {
    if (!(await confirmRestore())) return;
    try {
      const result = await invoke<{ appearance?: Preferences; hidden?: ReturnType<typeof getHiddenGames>; collections?: ReturnType<typeof getCollections>; dashboard?: unknown } | null>("import_backup");
      if (!result) { status.textContent = "Restauration annulée."; return; }
      if (result.appearance) savePreferences({ ...defaults, ...result.appearance });
      if (Array.isArray(result.hidden)) setHiddenGames(result.hidden);
      saveCollections(Array.isArray(result.collections) ? result.collections : []);
      saveDashboardSettings(normalizeDashboard(result.dashboard));
      location.reload();
    } catch (error) { status.textContent = String(error); }
  };
}
