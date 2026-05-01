import {
  applyRemoveThree,
  applyShuffleTypes,
  applyUndo,
  cloneLevelState,
  restoreStashTile,
  selectTile,
} from "./game-core.mjs";

function mulberry32(seed) {
  let value = seed >>> 0;
  return function random() {
    value += 0x6d2b79f5;
    let result = Math.imul(value ^ (value >>> 15), 1 | value);
    result ^= result + Math.imul(result ^ (result >>> 7), 61 | result);
    return ((result ^ (result >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(items, seed) {
  const random = mulberry32(seed);
  const next = [...items];
  for (let index = next.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(random() * (index + 1));
    [next[index], next[swapIndex]] = [next[swapIndex], next[index]];
  }
  return next;
}

function getPhase(removed, total) {
  const removedRatio = removed / total;
  if (removedRatio < 0.25) return "early";
  if (removedRatio < 0.7) return "mid";
  return "late";
}

function getRegionWeight(moldType, phase) {
  if (phase === "early") {
    if (moldType === 1) return 22;
    if (moldType === 0) return 14;
    if (moldType === 2) return -6;
    if (moldType === 3) return -10;
  }

  if (phase === "mid") {
    if (moldType === 1) return 14;
    if (moldType === 0) return 10;
    if (moldType === 2) return 2;
    if (moldType === 3) return -2;
  }

  if (moldType === 1) return 8;
  if (moldType === 0) return 6;
  if (moldType === 2) return 12;
  if (moldType === 3) return 10;
  return 0;
}

function toStatusCode(tileState) {
  if (tileState === "slot") return 1;
  if (tileState === "removed") return 2;
  if (tileState === "stash") return 3;
  return 0;
}

function buildCompactContext(initialState) {
  const blockIds = Object.keys(initialState.tilesById)
    .map(Number)
    .sort((left, right) => left - right);
  const idToIndex = new Map(blockIds.map((blockId, index) => [blockId, index]));
  const total = blockIds.length;
  const baseStatus = new Int8Array(total);
  const baseCover = new Int16Array(total);
  const baseTypes = new Int8Array(total);
  const layers = new Int16Array(total);
  const moldTypes = new Int8Array(total);
  const covers = Array.from({ length: total }, () => []);

  for (const [index, blockId] of blockIds.entries()) {
    const tile = initialState.tilesById[blockId];
    baseStatus[index] = toStatusCode(tile.state);
    baseCover[index] = tile.remainingCoverCount;
    baseTypes[index] = tile.tileType;
    layers[index] = tile.layer;
    moldTypes[index] = tile.moldType;
  }

  for (const [upperIdText, lowerIds] of Object.entries(initialState.coversMap)) {
    const upperIndex = idToIndex.get(Number(upperIdText));
    if (upperIndex == null) continue;
    for (const lowerId of lowerIds) {
      const lowerIndex = idToIndex.get(Number(lowerId));
      if (lowerIndex != null) covers[upperIndex].push(lowerIndex);
    }
  }

  return {
    blockIds,
    idToIndex,
    total,
    baseStatus,
    baseCover,
    baseTypes,
    layers,
    moldTypes,
    covers,
    unlockWeights: covers.map((lowerIds) => lowerIds.length),
    removeThreeLimit: initialState.powerupLimits?.removeThree ?? 1,
    shuffleLimit: initialState.powerupLimits?.shuffle ?? 1,
  };
}

function createCompactState(context, sourceState) {
  const slot = sourceState.slotTileIds
    .map((tileId) => context.idToIndex.get(tileId))
    .filter((index) => index != null);
  const stash = sourceState.stashTileIds
    .map((tileId) => context.idToIndex.get(tileId))
    .filter((index) => index != null);

  return {
    status: new Int8Array(context.baseStatus),
    cover: new Int16Array(context.baseCover),
    types: new Int8Array(context.baseTypes),
    slot,
    stash,
    removed: sourceState.removedTileIds.length,
    usedRemoveThree: sourceState.usedPowerups.removeThree ?? 0,
    usedShuffle: sourceState.usedPowerups.shuffle ?? 0,
    usedUndo: Boolean(sourceState.usedPowerups.undo),
    rngSeed: sourceState.rngSeed,
    shuffleCount: sourceState.shuffleCount ?? 0,
    score: 0,
    actions: [],
  };
}

function cloneCompactState(state) {
  return {
    status: new Int8Array(state.status),
    cover: new Int16Array(state.cover),
    types: new Int8Array(state.types),
    slot: [...state.slot],
    stash: [...state.stash],
    removed: state.removed,
    usedRemoveThree: state.usedRemoveThree,
    usedShuffle: state.usedShuffle,
    usedUndo: state.usedUndo,
    rngSeed: state.rngSeed,
    shuffleCount: state.shuffleCount,
    score: state.score,
    actions: [...state.actions],
  };
}

function getVisibleIndexes(context, state) {
  const visible = [];
  for (let index = 0; index < context.total; index += 1) {
    if (state.status[index] === 0 && state.cover[index] === 0) {
      visible.push(index);
    }
  }
  return visible;
}

function getSlotCounts(state) {
  const counts = Array(16).fill(0);
  for (const tileIndex of state.slot) {
    counts[state.types[tileIndex]] += 1;
  }
  return counts;
}

function resolveCompactTriples(state) {
  let resolved = false;

  while (true) {
    const buckets = Array.from({ length: 16 }, () => []);
    for (const tileIndex of state.slot) {
      buckets[state.types[tileIndex]].push(tileIndex);
    }

    const matching = buckets.find((bucket) => bucket.length >= 3);
    if (!matching) break;

    const removed = new Set(matching.slice(0, 3));
    state.slot = state.slot.filter((tileIndex) => !removed.has(tileIndex));
    for (const tileIndex of removed) {
      state.status[tileIndex] = 2;
      state.removed += 1;
    }
    resolved = true;
  }

  return resolved;
}

function toPublicAction(context, action) {
  if (action.kind === "pick") {
    return { kind: "pick", tileId: context.blockIds[action.tileIndex] };
  }
  if (action.kind === "restore") {
    return { kind: "restore", tileId: context.blockIds[action.tileIndex] };
  }
  if (action.kind === "shuffle") {
    return { kind: "shuffle", seed: action.seed };
  }
  return { kind: action.kind };
}

function applyCompactAction(context, state, action) {
  if (action.kind === "pick") {
    const tileIndex = action.tileIndex;
    if (state.status[tileIndex] !== 0 || state.cover[tileIndex] !== 0 || state.slot.length >= 7) {
      return false;
    }

    state.status[tileIndex] = 1;
    state.slot.push(tileIndex);
    for (const lowerIndex of context.covers[tileIndex]) {
      if (state.status[lowerIndex] === 0 && state.cover[lowerIndex] > 0) {
        state.cover[lowerIndex] -= 1;
      }
    }
    resolveCompactTriples(state);
    return state.slot.length < 7 || state.removed === context.total;
  }

  if (action.kind === "restore") {
    const stashIndex = state.stash.indexOf(action.tileIndex);
    if (stashIndex < 0 || state.slot.length >= 7) return false;

    state.stash.splice(stashIndex, 1);
    state.status[action.tileIndex] = 1;
    state.slot.push(action.tileIndex);
    resolveCompactTriples(state);
    return state.slot.length < 7 || state.removed === context.total;
  }

  if (action.kind === "remove3") {
    if (
      state.usedRemoveThree >= context.removeThreeLimit ||
      state.slot.length < 3
    ) {
      return false;
    }

    const removedFromSlot = state.slot.splice(0, 3);
    for (const tileIndex of removedFromSlot) {
      state.status[tileIndex] = 3;
      state.stash.push(tileIndex);
    }
    state.usedRemoveThree += 1;
    return true;
  }

  if (action.kind === "shuffle") {
    if (state.usedShuffle >= context.shuffleLimit) return false;

    const livingIndexes = [];
    for (let index = 0; index < context.total; index += 1) {
      if (state.status[index] !== 2) livingIndexes.push(index);
    }

    const shuffledTypes = shuffle(
      livingIndexes.map((tileIndex) => state.types[tileIndex]),
      action.seed,
    );
    livingIndexes.forEach((tileIndex, index) => {
      state.types[tileIndex] = shuffledTypes[index];
    });

    state.usedShuffle += 1;
    state.shuffleCount += 1;
    state.rngSeed = action.seed;
    resolveCompactTriples(state);
    return state.slot.length < 7 || state.removed === context.total;
  }

  return false;
}

function scoreCompactState(context, state) {
  if (state.removed === context.total) return 1_000_000_000 - state.slot.length * 100;

  const phase = getPhase(state.removed, context.total);
  const slotCounts = getSlotCounts(state);
  let pairBonus = 0;
  let singletonPenalty = 0;
  let liveTypePenalty = 0;

  for (let type = 1; type <= 15; type += 1) {
    const count = slotCounts[type];
    if (count > 0) liveTypePenalty += 34;
    if (count === 2) pairBonus += 90;
    if (count === 1) singletonPenalty += 38;
  }

  let visibleUnlockBonus = 0;
  let safeBufferBonus = 0;
  const visible = getVisibleIndexes(context, state);
  for (const tileIndex of visible) {
    visibleUnlockBonus += context.unlockWeights[tileIndex];
    if (
      (context.moldTypes[tileIndex] === 2 || context.moldTypes[tileIndex] === 3) &&
      phase !== "late"
    ) {
      safeBufferBonus += 1;
    }
  }

  return (
    state.removed * 1700 +
    visible.length * 20 +
    visibleUnlockBonus * 8 +
    safeBufferBonus * 4 +
    pairBonus -
    singletonPenalty -
    liveTypePenalty -
    state.slot.length * 90 -
    state.stash.length * 28 -
    state.usedRemoveThree * 25 -
    state.usedShuffle * 15
  );
}

function rankCompactActions(context, state, options) {
  if (state.slot.length >= 7) {
    return state.usedRemoveThree < context.removeThreeLimit ? [{ kind: "remove3", score: 1200 }] : [];
  }

  const phase = getPhase(state.removed, context.total);
  const slotCounts = getSlotCounts(state);
  const slotPressure = state.slot.length;
  const actions = [];

  for (const tileIndex of getVisibleIndexes(context, state)) {
    const slotMatch = slotCounts[state.types[tileIndex]];
    const startsNewType = slotMatch === 0;
    let score =
      slotMatch * 230 +
      (slotMatch >= 2 ? 600 : 0) +
      context.unlockWeights[tileIndex] * 30 +
      context.layers[tileIndex] * 4 +
      getRegionWeight(context.moldTypes[tileIndex], phase);

    if (slotPressure >= 4 && startsNewType) score -= 140;
    if (slotPressure >= 5 && startsNewType) score -= 330;
    if (slotPressure >= 6 && startsNewType) score -= 700;
    if (
      phase !== "late" &&
      (context.moldTypes[tileIndex] === 2 || context.moldTypes[tileIndex] === 3) &&
      startsNewType
    ) {
      score -= 60;
    }

    actions.push({
      kind: "pick",
      tileIndex,
      score,
    });
  }

  actions.sort((left, right) => right.score - left.score);
  const ranked = actions.slice(0, options.maxVisibleMoves);

  if (state.stash.length > 0 && state.slot.length <= 5) {
    const stashActions = state.stash
      .map((tileIndex) => {
        const slotMatch = slotCounts[state.types[tileIndex]];
        return {
          kind: "restore",
          tileIndex,
          score:
            slotMatch * 220 +
            (slotMatch >= 2 ? 420 : 0) +
            getRegionWeight(context.moldTypes[tileIndex], phase) -
            context.layers[tileIndex] * 2,
        };
      })
      .sort((left, right) => right.score - left.score)
      .slice(0, options.maxStashMoves);
    ranked.push(...stashActions);
  }

  if (
    state.usedRemoveThree < context.removeThreeLimit &&
    state.slot.length >= options.removeAtSlot
  ) {
    ranked.push({
      kind: "remove3",
      score: state.slot.length >= 6 ? 1200 : 520,
    });
  }

  if (
    state.usedShuffle < context.shuffleLimit &&
    state.slot.length >= 5 &&
    state.removed >= options.shuffleAfter
  ) {
    for (let index = 0; index < options.shuffleSeedCount; index += 1) {
      ranked.push({
        kind: "shuffle",
        seed:
          state.rngSeed +
          options.shuffleSeedDelta +
          state.shuffleCount +
          options.shuffleAfter * 17 +
          index * 104729,
        score: state.slot.length >= 6 ? 850 : 300,
      });
    }
  }

  return ranked.sort((left, right) => right.score - left.score);
}

function hashCompactState(state) {
  const parts = [];
  for (let index = 0; index < state.status.length; index += 1) {
    if (state.status[index] !== 2) {
      parts.push(
        String.fromCharCode(65 + state.status[index]),
        state.types[index].toString(16),
      );
    } else {
      parts.push("R");
    }
  }

  return [
    parts.join(""),
    state.slot.map((tileIndex) => state.types[tileIndex]).join(","),
    state.stash.map((tileIndex) => state.types[tileIndex]).join(","),
    state.usedRemoveThree,
    state.usedShuffle,
    state.removed,
  ].join("|");
}

async function searchCompactRound(context, startState, options, round, exploredOffset) {
  let frontier = [cloneCompactState(startState)];
  let best = frontier[0];
  let explored = 0;

  for (let depth = 0; depth < options.maxDepth; depth += 1) {
    const nextFrontier = [];
    const seenThisDepth = new Set();

    for (const candidate of frontier) {
      if (candidate.removed === context.total) {
        return { best: candidate, explored };
      }

      const actions = rankCompactActions(context, candidate, options);
      for (const action of actions) {
        const nextState = cloneCompactState(candidate);
        if (!applyCompactAction(context, nextState, action)) continue;

        nextState.actions.push(toPublicAction(context, action));
        nextState.score = scoreCompactState(context, nextState);
        explored += 1;

        const hash = hashCompactState(nextState);
        if (seenThisDepth.has(hash)) continue;
        seenThisDepth.add(hash);

        if (
          nextState.removed > best.removed ||
          (nextState.removed === best.removed && nextState.score > best.score)
        ) {
          best = nextState;
        }

        if (nextState.removed === context.total) {
          return { best: nextState, explored };
        }

        nextFrontier.push(nextState);
      }
    }

    nextFrontier.sort((left, right) => right.score - left.score);
    frontier = nextFrontier.slice(0, options.beamWidth);

    if (options.onProgress && depth % options.progressEvery === 0) {
      await options.onProgress({
        depth,
        round,
        frontier: frontier.length,
        bestRemoved: best.removed,
        explored: exploredOffset + explored,
      });
    }

    if (frontier.length === 0) break;
  }

  return { best, explored };
}

function applyActionToState(targetState, action) {
  if (action.kind === "pick") {
    return selectTile(targetState, action.tileId).ok;
  }
  if (action.kind === "restore") {
    return restoreStashTile(targetState, action.tileId).ok;
  }
  if (action.kind === "remove3") {
    return applyRemoveThree(targetState);
  }
  if (action.kind === "shuffle") {
    return applyShuffleTypes(targetState, action.seed);
  }
  if (action.kind === "undo") {
    return applyUndo(targetState);
  }
  return false;
}

function replayActions(initialState, actions) {
  const state = cloneLevelState(initialState);
  for (const action of actions) {
    applyActionToState(state, action);
  }
  return state;
}

export async function solveLevel(initialState, rawOptions = {}) {
  const options = {
    beamWidth: rawOptions.beamWidth ?? 300,
    maxDepth: rawOptions.maxDepth ?? 100,
    maxVisibleMoves: rawOptions.maxVisibleMoves ?? 10,
    maxStashMoves: rawOptions.maxStashMoves ?? 5,
    removeAtSlot: rawOptions.removeAtSlot ?? 6,
    relayRounds: rawOptions.relayRounds ?? 6,
    shuffleAfter: rawOptions.shuffleAfter ?? 120,
    shuffleSeedCount: rawOptions.shuffleSeedCount ?? 4,
    shuffleSeedDelta: rawOptions.shuffleSeedDelta ?? 7919,
    progressEvery: rawOptions.progressEvery ?? 10,
    onProgress: rawOptions.onProgress ?? null,
  };

  const context = buildCompactContext(initialState);
  let current = createCompactState(context, initialState);
  current.score = scoreCompactState(context, current);
  let best = current;
  let explored = 0;
  let rounds = 0;

  for (let round = 1; round <= options.relayRounds; round += 1) {
    rounds = round;
    const removedBefore = current.removed;
    const result = await searchCompactRound(context, current, options, round, explored);
    explored += result.explored;
    current = result.best;

    if (
      current.removed > best.removed ||
      (current.removed === best.removed && current.score > best.score)
    ) {
      best = current;
    }

    if (current.removed === context.total || current.removed <= removedBefore) {
      break;
    }
  }

  const state = replayActions(initialState, best.actions);

  return {
    solved: best.removed === context.total,
    actions: best.actions,
    state,
    explored,
    bestRemoved: best.removed,
    rounds,
  };
}

export function describeAction(action) {
  if (action.kind === "pick") return `点选 #${action.tileId}`;
  if (action.kind === "restore") return `放回暂存 #${action.tileId}`;
  if (action.kind === "remove3") return "使用移出 3 张";
  if (action.kind === "shuffle") return "使用洗牌";
  if (action.kind === "undo") return "使用撤回";
  return action.kind;
}
