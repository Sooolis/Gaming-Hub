import { gameNameCandidates } from "./covers";
import type { Game } from "./games";

type GameIdentity = Pick<Game, "name" | "path" | "launchUri">;

function titleKey(name: string): string {
  return name.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

function pathKey(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

export function sameGame(a: GameIdentity, b: GameIdentity): boolean {
  if (a.launchUri && b.launchUri && pathKey(a.launchUri) === pathKey(b.launchUri)) return true;
  const ap = pathKey(a.path);
  const bp = pathKey(b.path);
  if (ap === bp) return true;
  const an = titleKey(a.name);
  const bn = titleKey(b.name);
  if (an && an === bn) return true;
  // A manually selected executable may belong to a detected installation folder.
  if (ap.endsWith(".exe") && !bp.endsWith(".exe") && ap.startsWith(bp + "/")) return true;
  if (bp.endsWith(".exe") && !ap.endsWith(".exe") && bp.startsWith(ap + "/")) return true;
  if (ap.endsWith(".exe") && bn.length >= 4 &&
      gameNameCandidates(a.path).some(name => titleKey(name) === bn)) return true;
  if (bp.endsWith(".exe") && an.length >= 4 &&
      gameNameCandidates(b.path).some(name => titleKey(name) === an)) return true;
  return false;
}

export function mergeDuplicateGames(input: Game[]): Game[] {
  const unique: Game[] = [];
  for (const game of input) {
    const existing = unique.find(item => sameGame(item, game));
    if (!existing) {
      unique.push({ ...game });
      continue;
    }
    existing.favorite ||= game.favorite;
    existing.image ||= game.image;
    existing.lastPlayed = Math.max(existing.lastPlayed || 0, game.lastPlayed || 0) || null;
    existing.collectionIds = [...new Set([...(existing.collectionIds || []), ...(game.collectionIds || [])])];
    existing.status ||= game.status;
    existing.store ||= game.store;
    if (!existing.launchUri && game.launchUri) {
      existing.path = game.path;
      existing.launchUri = game.launchUri;
    }
  }
  return unique;
}
