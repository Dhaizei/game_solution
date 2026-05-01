import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  applyRemoveThree,
  generateOcclusionFromLevel,
  getVisibleTiles,
  loadLevel,
  restoreStashTile,
  selectTile,
} from "../game-core.mjs";
import { solveLevel } from "../solver.mjs";

const rootDir = path.resolve(import.meta.dirname, "..");
const levelJson = JSON.parse(
  fs.readFileSync(path.join(rootDir, "data/900071.json"), "utf8"),
);
const occlusionJson = JSON.parse(
  fs.readFileSync(path.join(rootDir, "data/900071-occlusion.json"), "utf8"),
);

function countByType(state) {
  const counts = new Map();
  for (const tile of Object.values(state.tilesById)) {
    counts.set(tile.tileType, (counts.get(tile.tileType) ?? 0) + 1);
  }
  return counts;
}

function layerTwentyThreeVisibleCount(state) {
  return getVisibleTiles(state).filter((tile) => tile.layer === 23).length;
}

const state = loadLevel(levelJson, occlusionJson, 900071);

assert.equal(Object.keys(state.tilesById).length, 234, "should create 234 tiles");

const counts = countByType(state);
for (const [type, quota] of Object.entries(levelJson.blockTypeData)) {
  assert.equal(counts.get(Number(type)), quota * 3, `type ${type} count mismatch`);
}

assert.equal(state.visibleTileIds.length, 38, "opening visible tile count should be 38");
assert.equal(layerTwentyThreeVisibleCount(state), 4, "top layer should expose 4 tiles on start");

const generatedOcclusion = generateOcclusionFromLevel(levelJson);
const generatedState = loadLevel(levelJson, null, 900071);
const truthPairs = new Set(
  Object.entries(occlusionJson).flatMap(([lowerId, upperIds]) =>
    upperIds.map((upperId) => `${lowerId}->${upperId}`),
  ),
);
const generatedPairs = new Set(
  Object.entries(generatedOcclusion).flatMap(([lowerId, upperIds]) =>
    upperIds.map((upperId) => `${lowerId}->${upperId}`),
  ),
);
for (const pair of truthPairs) {
  assert.equal(generatedPairs.has(pair), true, `generated occlusion should include ${pair}`);
}
assert.equal(generatedState.visibleTileIds.length, 38, "generated occlusion should preserve opening visible count");

for (const tile of Object.values(state.tilesById)) {
  const inOcclusion = Object.prototype.hasOwnProperty.call(
    occlusionJson,
    String(tile.blockId),
  );
  if (!inOcclusion) {
    assert.equal(tile.remainingCoverCount, 0, `tile ${tile.blockId} should start visible`);
  }
}

const clickable = getVisibleTiles(state)[0];
const coveredTiles = [...(state.coversMap[clickable.blockId] ?? [])];
const beforeCounts = new Map(
  coveredTiles.map((tileId) => [tileId, state.tilesById[tileId].remainingCoverCount]),
);
selectTile(state, clickable.blockId);
for (const lowerId of coveredTiles) {
  assert.equal(
    state.tilesById[lowerId].remainingCoverCount,
    beforeCounts.get(lowerId) - 1,
    `tile ${lowerId} should unlock by one after removing upper tile`,
  );
}

const solverResult = await solveLevel(loadLevel(levelJson, occlusionJson, 900071), {
  beamWidth: 20,
  maxDepth: 18,
  maxVisibleMoves: 4,
  maxStashMoves: 2,
  progressEvery: 999,
});
assert.ok(
  solverResult.actions.length > 0,
  "solver should produce a non-empty candidate action chain",
);

const rescueState = loadLevel(levelJson, occlusionJson, 900071);
const openingTiles = [...rescueState.visibleTileIds.slice(0, 7)];
for (const tileId of openingTiles) {
  selectTile(rescueState, tileId);
}
assert.equal(rescueState.result, "lose", "seven unmerged slot tiles should lose");
const movedTileIds = rescueState.slotTileIds.slice(0, 3);
assert.equal(applyRemoveThree(rescueState), true, "remove-three should rescue a full slot");
assert.equal(rescueState.result, "playing", "remove-three should resume play");
assert.deepEqual(rescueState.stashTileIds, movedTileIds, "remove-three should stash the first three slot tiles");
assert.equal(restoreStashTile(rescueState, movedTileIds[0]).ok, true, "stashed tiles should be restorable");

console.log("All tests passed.");
