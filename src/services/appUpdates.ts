import { invoke } from "@tauri-apps/api/core";

type UpdateInfo = { current: string; latest: string; available: boolean; releaseUrl: string; downloadUrl?: string | null };
const repository = () => "https://github.com/Sooolis/Gaming-Hub.git";
let checking = false;
let latest: UpdateInfo | null = null;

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
  const version = document.querySelector(".version");
  try {
    const current = await invoke<string>("app_version");
    if (version) version.textContent = `GAMING HUB · ${current}`;
  } catch (error) { console.error(error); }
  const button = document.querySelector<HTMLButtonElement>("#app-update");
  if (button) button.onclick = () => void openUpdate();
  const interval = 6 * 60 * 60 * 1000;
  let lastCheck = 0;
  const backgroundCheck = async () => {
    if (checking) return;
    checking = true;
    lastCheck = Date.now();
    try { await check(); } catch (error) { console.error("Vérification des versions impossible :", error); }
    finally { checking = false; }
  };
  void backgroundCheck();
  const checkIfDue = () => {
    if (!document.hidden && Date.now() - lastCheck >= interval) void backgroundCheck();
  };
  window.setInterval(checkIfDue, interval);
  document.addEventListener("visibilitychange", checkIfDue);
}

export function mountUpdateSettings(container: HTMLElement) {
  const section = document.createElement("div");
  section.className = "settings-card";
  section.innerHTML = `<h3>Mises à jour de Gaming Hub</h3>
    <p>Vérifie les versions publiées de Gaming Hub sur GitHub.</p>
    <div class="settings-actions">
      <button class="scan-games-btn" id="check-app-update">Vérifier les mises à jour</button>
      <button class="scan-games-btn" id="download-app-update" hidden>Télécharger la mise à jour</button>
    </div><p class="preference-status" role="status"></p>`;
  container.append(section);
  const status = section.querySelector<HTMLElement>(".preference-status")!;
  const download = section.querySelector<HTMLButtonElement>("#download-app-update")!;
  download.hidden = !latest?.available;
  download.onclick = () => void openUpdate(status);
  const checkButton = section.querySelector<HTMLButtonElement>("#check-app-update")!;
  checkButton.onclick = async () => {
    try {
      checkButton.disabled = true;
      status.textContent = "Vérification en cours…";
      download.hidden = true;
      const result = await check();
      if (!result) { status.textContent = "Vérification indisponible."; return; }
      status.textContent = result.available ? `Version ${result.latest} disponible (installée : ${result.current}).` : `Gaming Hub est à jour (${result.current}).`;
      download.hidden = !result.available;
    } catch (error) { status.textContent = String(error); }
    finally { checkButton.disabled = false; }
  };
}
