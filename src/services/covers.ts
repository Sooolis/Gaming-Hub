import { invoke } from "@tauri-apps/api/core";

type IgdbGame = { id: number; name: string; cover?: { image_id: string } | null };

function normalize(name: string): string {
  return name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ").trim();
}

// Ignore common executable and installation folder names when choosing a title.
const generic = /^(?:bin|bin64|win32|win64|windows|windowsclient|client|game|games|binaries|shipping|release|x64|x86|launcher|live|retail|system|play|start)$/i;

export function gameNameCandidates(path: string): string[] {
  const parts = path.split(/[\\/]/).filter(Boolean);
  const exe = (parts.pop() || "").replace(/\.exe$/i, "")
    .replace(/(?:[-_ ](?:win64|win32|shipping|x64|x86|shipping64))+$/i, "")
    .replace(/[_-]+/g, " ").trim();
  const candidates: string[] = [];
  const add = (value: string) => {
    const name = value.replace(/[_-]+/g, " ").trim();
    if (name && !generic.test(name) && !candidates.some(c => normalize(c) === normalize(name))) candidates.push(name);
  };
  // Store library directories identify the product even when the executable has an internal name.
  const markers = ["steamapps/common", "epic games", "ubisoft game launcher/games", "gog games", "xboxgames"];
  const lower = parts.map(p => p.toLowerCase());
  for (const marker of markers) {
    const sequence = marker.split("/");
    const index = lower.findIndex((_, i) => sequence.every((part, j) => lower[i + j] === part));
    if (index >= 0 && parts[index + sequence.length]) add(parts[index + sequence.length]);
  }
  add(exe);
  for (const part of parts.slice(-5).reverse()) {
    if (!/^[a-z]:$/i.test(part)) add(part);
  }
  return candidates.slice(0, 5);
}

export async function findGameCover(names: string[], launchUri?: string | null): Promise<string | null> {
  const bundled = await invoke<string | null>("default_cover", { names, launchUri: launchUri || null });
  if (bundled) return bundled;
  if (!(await invoke<boolean>("has_twitch_credentials"))) return null;
  for (const name of names) {
    if (!normalize(name)) continue;
    const results = await invoke<IgdbGame[]>("search_igdb_games", { name });
    const query = normalize(name);
    const ranked = results.map(game => {
      const title = normalize(game.name);
      const score = title === query ? 3 :
        title.startsWith(query + " ") ? 2 :
        query.startsWith(title + " ") && title.length >= 5 ? 1 : 0;
      return { game, score };
    }).sort((a, b) => b.score - a.score);
    const match = ranked.find(item => item.score >= 2 && item.game.cover?.image_id);
    if (match?.game.cover) {
      return await invoke<string>("download_igdb_cover", { imageId: match.game.cover.image_id });
    }
  }
  return null;
}
