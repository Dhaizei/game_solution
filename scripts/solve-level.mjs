import fs from "node:fs";
import path from "node:path";
import { loadLevel } from "../game-core.mjs";
import { describeAction, solveLevel } from "../solver.mjs";

const rootDir = path.resolve(import.meta.dirname, "..");
const levelJson = JSON.parse(
  fs.readFileSync(path.join(rootDir, "data/900071.json"), "utf8"),
);
const occlusionJson = JSON.parse(
  fs.readFileSync(path.join(rootDir, "data/900071-occlusion.json"), "utf8"),
);

const seed = Number(process.argv[2] ?? 900071);
const state = loadLevel(levelJson, occlusionJson, seed);

const result = await solveLevel(state, {
  beamWidth: 300,
  maxDepth: 100,
  maxVisibleMoves: 10,
  maxStashMoves: 5,
  removeAtSlot: 6,
  relayRounds: 6,
  shuffleAfter: 120,
  shuffleSeedCount: 4,
  progressEvery: 10,
  onProgress: async (progress) => {
    console.log(
      `[progress] round=${progress.round} depth=${progress.depth} frontier=${progress.frontier} bestRemoved=${progress.bestRemoved} explored=${progress.explored}`,
    );
  },
});

console.log(
  JSON.stringify(
    {
      seed,
      solved: result.solved,
      bestRemoved: result.bestRemoved,
      explored: result.explored,
      actionCount: result.actions.length,
      finalResult: result.state.result,
      usedPowerups: result.state.usedPowerups,
      slotCount: result.state.slotTileIds.length,
      stashCount: result.state.stashTileIds.length,
      preview: result.actions.slice(0, 16).map(describeAction),
      powerups: result.actions
        .filter((action) => action.kind !== "pick")
        .map(describeAction),
    },
    null,
    2,
  ),
);
