import assert from "node:assert/strict";
import { createServer } from "vite";

const server = await createServer({ server: { middlewareMode: true }, appType: "custom" });
try {
  const { normalizeDashboard, widgetGames } = await server.ssrLoadModule("/src/services/dashboard.ts");
  assert.deepEqual(normalizeDashboard(null).order, ["recent", "favorites", "time"]);
  const settings = normalizeDashboard({
    enabled: false, order: ["time", "time", "unknown"], visible: [], limit: 999,
  });
  assert.deepEqual(settings, {
    enabled: false, order: ["time", "recent", "favorites"], visible: [], limit: 3,
  });
  const games = [
    { id: "a", name: "Alpha", favorite: true, lastPlayed: 10 },
    { id: "b", name: "Beta", favorite: false, lastPlayed: 30 },
    { id: "c", name: "Charlie", favorite: true, lastPlayed: null },
  ];
  assert.deepEqual(widgetGames("recent", games, {}, 3).map(g => g.id), ["b", "a"]);
  assert.deepEqual(widgetGames("favorites", games, {}, 3).map(g => g.id), ["a", "c"]);
  assert.deepEqual(widgetGames("time", games, { a: 10, b: 20 }, 1).map(g => g.id), ["b"]);
  assert.deepEqual(games.map(g => g.id), ["a", "b", "c"]);
  console.log("Tableau de bord vérifié.");
} finally {
  await server.close();
}
