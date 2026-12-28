import { invoke } from "@tauri-apps/api/core";
import { getPreferences, savePreferences } from "./preferences";

type UpdateInfo = { current: string; latest: string; available: boolean; releaseUrl: string; downloadUrl?: string | null };
let defaultRepository = "";
let checking = false;
let latest: UpdateInfo | null = null;
const repository = () => getPreferences().updateRepository.trim() || defaultRepository;

async function check(): Promise<UpdateInfo | null> {
  const repo = repository();
  const button = document.querySelector<HTMLButtonElement>("#app-update");
  latest = null;
  if (button) button.hidden = true;
  if (!repo) return null;
  const result = await invoke<UpdateInfo>("check_app_update", { repositoryUrl: repo });
  latest = result;
  if (button) {
    button.hidden = !result.available;
    button.textContent = `Mise à jour ${result.latest}`;
  }
  return result;
}

async function openUpdate(status?: HTMLElement) {
  try {
    await invoke("open_app_update", { repositoryUrl: repository() });
    if (status) status.textContent = "La page de téléchargement est ouverte dans ton navigateur.";
  } catch (error) {
    if (status) status.textContent = String(error);
    else alert(String(error));
  }
}

export async function initializeUpdates() {
  try { defaultRepository = await invoke<string>("default_update_repository"); }
  catch (error) { console.error(error); }
  const version = document.querySelector(".version");
  try {
    const current = await invoke<string>("app_version");
    if (version) version.textContent = `GAMING HUB · ${current}`;
  } catch (error) { console.error(error); }
  const button = document.querySelector<HTMLButtonElement>("#app-update");
  if (button) button.onclick = () => void openUpdate();
  const backgroundCheck = async () => {
    if (checking) return;
    checking = true;
    try { await check(); } catch (error) { console.error("Vérification des versions impossible :", error); }
    finally { checking = false; }
  };
  void backgroundCheck();
  window.setInterval(() => void backgroundCheck(), 6 * 60 * 60 * 1000);
}

export function mountUpdateSettings(container: HTMLElement) {
  const section = document.createElement("div");
  section.className = "settings-card";
  section.innerHTML = `<h3>Mises à jour de Gaming Hub</h3>
    <p>Indique le dépôt public GitHub ou GitLab contenant les versions publiées.</p>
    <label>Adresse du dépôt <input id="update-repository" type="url" placeholder="https://github.com/proprietaire/depot" /></label>
    <div class="settings-actions">
      <button class="scan-games-btn" id="check-app-update">Enregistrer et vérifier</button>
      <button class="scan-games-btn" id="download-app-update" hidden>Télécharger la mise à jour</button>
    </div><p class="preference-status" role="status"></p>`;
  container.append(section);
  const input = section.querySelector<HTMLInputElement>("#update-repository")!;
  const status = section.querySelector<HTMLElement>(".preference-status")!;
  const download = section.querySelector<HTMLButtonElement>("#download-app-update")!;
  input.value = getPreferences().updateRepository || defaultRepository;
  download.hidden = !latest?.available;
  download.onclick = () => void openUpdate(status);
  section.querySelector<HTMLButtonElement>("#check-app-update")!.onclick = async () => {
    const value = input.value.trim();
    try {
      if (value) {
        const url = new URL(value);
        if (url.protocol !== "https:" || !["github.com", "gitlab.com"].includes(url.hostname)) throw new Error("Adresse GitHub ou GitLab HTTPS requise.");
      }
      savePreferences({ ...getPreferences(), updateRepository: value });
      status.textContent = "Vérification en cours…";
      download.hidden = true;
      const result = await check();
      if (!result) { status.textContent = "Configure un dépôt pour vérifier les versions."; return; }
      status.textContent = result.available ? `Version ${result.latest} disponible (installée : ${result.current}).` : `Gaming Hub est à jour (${result.current}).`;
      download.hidden = !result.available;
    } catch (error) { status.textContent = String(error); }
  };
}
