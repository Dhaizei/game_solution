import {
  applyRemoveThree,
  applyShuffleTypes,
  applyUndo,
  restoreStashTile,
  selectTile,
} from "./game-core.mjs";
import { compareSeeds, runDifficultyRollouts } from "./difficulty.mjs";
import { solveLevel } from "./solver.mjs";

function applyActionToState(targetState, action) {
  if (action.kind === "pick") {
    selectTile(targetState, action.tileId);
  } else if (action.kind === "restore") {
    restoreStashTile(targetState, action.tileId);
  } else if (action.kind === "remove3") {
    applyRemoveThree(targetState);
  } else if (action.kind === "shuffle") {
    applyShuffleTypes(targetState, action.seed);
  } else if (action.kind === "undo") {
    applyUndo(targetState);
  }
}

self.onmessage = async (event) => {
  const { type, requestId, state, levelJson, occlusionJson } = event.data ?? {};
  if (type === "analyzeDifficulty") {
    const payload = runDifficultyRollouts(state, {
      trials: 36,
      maxSteps: 180,
      seed: state.rngSeed,
    });
    self.postMessage({
      type: "difficultyResult",
      requestId,
      payload,
    });
    return;
  }

  if (type === "compareSeeds") {
    const payload = compareSeeds(levelJson, occlusionJson, {
      baseSeed: state.rngSeed,
      seedCount: 18,
      trialsPerSeed: 8,
      maxSteps: 120,
    });
    self.postMessage({
      type: "seedCompareResult",
      requestId,
      payload,
    });
    return;
  }

  if (type !== "solve") return;

  const simulatedState = state;
  const result = await solveLevel(simulatedState, {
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
      self.postMessage({
        type: "progress",
        requestId,
        rounds: progress.round,
        progress,
      });
    },
  });

  for (const action of result.actions) {
    applyActionToState(simulatedState, action);
    if (simulatedState.result !== "playing") break;
  }

  self.postMessage({
    type: "result",
    requestId,
    payload: {
      actions: result.actions,
      rounds: result.rounds,
      stalled: result.state.result === "playing",
      result: simulatedState.result,
      removed: simulatedState.removedTileIds.length,
    },
  });
};
