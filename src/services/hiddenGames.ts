import type { Game } from "./games";

type HiddenGame = Pick<Game, "name" | "path" | "launchUri">;
const storageKey = "gaming-hub.hidden-games";

export function getHiddenGames(): HiddenGame[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey) || "[]");
    return Array.isArray(value) ? value.filter(item =>
      item && typeof item.name === "string" && typeof item.path === "string"
    ) : [];
  } catch {
    return [];
  }
}

export function setHiddenGames(games: HiddenGame[]): void {
  localStorage.setItem(storageKey, JSON.stringify(games));
}

export function isHiddenGame(game: HiddenGame): boolean {
  const normalize = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  return getHiddenGames().some(hidden =>
    (hidden.launchUri && game.launchUri && hidden.launchUri.toLowerCase() === game.launchUri.toLowerCase()) ||
    hidden.path.toLowerCase() === game.path.toLowerCase() ||
    normalize(hidden.name) === normalize(game.name)
  );
}
