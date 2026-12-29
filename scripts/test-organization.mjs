import assert from "node:assert/strict";
import { createServer } from "vite";

const server = await createServer({
  server: { middlewareMode: true },
  appType: "custom",
});

try {
  const { filterLibrary, defaultFilters, gameStore } =
    await server.ssrLoadModule("/src/services/libraryOrganization.ts");
  const games = [
    { id: "a", name: "Alpha", path: "steam://rungameid/1", lastPlayed: 10, status: "playing", collectionIds: ["rpg"] },
    { id: "b", name: "Beta", path: "C:/Games/Beta.exe", store: "Epic Games", lastPlayed: 30, status: "completed" },
    { id: "c", name: "Charlie", path: "C:/Games/Charlie.exe", lastPlayed: null, collectionIds: ["rpg"] },
  ];
  const ids = (filters, times = {}) => filterLibrary(games, { ...defaultFilters, ...filters }, times).map(g => g.id);
  assert.equal(gameStore(games[0]), "Steam");
  assert.deepEqual(ids({ status: "backlog" }), ["c"]);
  assert.deepEqual(ids({ store: "Epic Games" }), ["b"]);
  assert.deepEqual(ids({ collection: "rpg" }), ["a", "c"]);
  assert.deepEqual(ids({ collection: "rpg", status: "playing" }), ["a"]);
  assert.deepEqual(ids({ sort: "recent" }), ["b", "a", "c"]);
  assert.deepEqual(ids({ sort: "time" }, { c: 120, a: 60 }), ["c", "a", "b"]);
  assert.deepEqual(games.map(g => g.id), ["a", "b", "c"]);
  console.log("Collections, filtres et tris vérifiés.");
} finally {
  await server.close();
}
