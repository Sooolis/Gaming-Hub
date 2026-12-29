import { invoke } from "@tauri-apps/api/core";
import { appDataDir, join } from "@tauri-apps/api/path";
import { copyFile, mkdir } from "@tauri-apps/plugin-fs";

export type GameStatus = "backlog" | "playing" | "completed" | "paused" | "abandoned";

export interface Game {
  id: string;
  name: string;
  path: string;
  launchUri?: string | null;
  favorite: boolean;
  lastPlayed: number | null;
  image?: string | null;
  status?: GameStatus | null;
  collectionIds?: string[];
  store?: string | null;
}

export async function getGames(): Promise<Game[]> {
  return await invoke<Game[]>("get_games");
}

export async function saveGames(games: Game[]): Promise<void> {
  await invoke("save_games", { games });
}

export async function launchGame(game: Game): Promise<void> {
  await invoke("launch_tracked_game", {
    path: game.launchUri || game.path,
    gameId: game.id,
    installation: game.path,
  });
}

export async function getPlayTimes(): Promise<Record<string, number>> {
  return await invoke("get_play_times");
}

export async function saveGameCover(
  sourcePath: string,
  gameId: string,
): Promise<string> {
  const directory = await join(await appDataDir(), "covers");

  await mkdir(directory, { recursive: true });

  const extension = sourcePath.split(".").pop() || "jpg";
  const destination = await join(directory, `${gameId}.${extension}`);

  await copyFile(sourcePath, destination);

  return destination;
}
