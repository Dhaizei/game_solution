import {
  applyRemoveThree,
  cloneLevelState,
  getVisibleTiles,
  loadLevel,
  selectTile,
} from "./game-core.mjs";

function makeRandom(seed) {
  let value = seed >>> 0;
  return function random() {
    value += 0x6d2b79f5;
    let result = Math.imul(value ^ (value >>> 15), 1 | value);
    result ^= result + Math.imul(result ^ (result >>> 7), 61 | result);
    return ((result ^ (result >>> 14)) >>> 0) / 4294967296;
  };
}

function getSlotCounts(state) {
  const counts = new Map();
  for (const tileId of state.slotTileIds) {
    const type = state.tilesById[tileId].tileType;
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  return counts;
}

function getMoveTraits(state, tile) {
  const slotCounts = getSlotCounts(state);
  const slotMatch = slotCounts.get(tile.tileType) ?? 0;
  const unlocks = (state.coversMap[tile.blockId] ?? []).filter(
    (lowerId) => state.tilesById[lowerId].state === "board",
  ).length;
  return {
    completesTriple: slotMatch >= 2,
    extendsPair: slotMatch === 1,
    startsNewType: slotMatch === 0,
    unlocks,
    isMainPile: tile.moldType === 1,
    isBuffer: tile.moldType === 2 || tile.moldType === 3,
  };
}

function scoreRolloutMove(state, tile, random) {
  const traits = getMoveTraits(state, tile);
  let score = 0;
  if (traits.completesTriple) score += 260;
  if (traits.extendsPair) score += 90;
  if (traits.startsNewType) score -= 45 + state.slotTileIds.length * 18;
  score += traits.unlocks * 24;
  score += traits.isMainPile ? 22 : 0;
  score -= traits.isBuffer && state.removedTileIds.length < 120 ? 24 : 0;
  score += tile.layer * 3;
  return score + random() * 12;
}

function diagnoseFailure(state, peakSlotTypes, bufferPicked) {
  const slotCounts = getSlotCounts(state);
  const singles = [...slotCounts.values()].filter((count) => count === 1).length;
  const pairs = [...slotCounts.values()].filter((count) => count === 2).length;
  const visible = getVisibleTiles(state);
  const visibleTypes = new Set(visible.map((tile) => tile.tileType));
  const pairCanBeCompleted = [...slotCounts.entries()].some(
    ([type, count]) => count === 2 && visibleTypes.has(type),
  );

  if (pairs >= 2 && !pairCanBeCompleted) return "对子补不到第三张";
  if (singles >= 4 || slotCounts.size >= 5 || peakSlotTypes >= 5) return "槽位杂色过多";
  if (bufferPicked >= 8 && state.removedTileIds.length < 90) return "外围缓冲消耗过早";
  if (visible.length <= 6) return "可选面过窄";
  return "中段推进效率不足";
}

export function analyzeStaticDifficulty(state) {
  const visible = getVisibleTiles(state);
  const visibleTypeCounts = new Map();
  for (const tile of visible) {
    visibleTypeCounts.set(tile.tileType, (visibleTypeCounts.get(tile.tileType) ?? 0) + 1);
  }

  const traits = visible.map((tile) => getMoveTraits(state, tile));
  const visibleTypeCount = visibleTypeCounts.size;
  const visiblePairTypes = [...visibleTypeCounts.values()].filter((count) => count >= 2).length;
  const visibleTripleTypes = [...visibleTypeCounts.values()].filter((count) => count >= 3).length;
  const safeMoves = traits.filter(
    (trait, index) =>
      trait.completesTriple ||
      trait.extendsPair ||
      trait.unlocks >= 2 ||
      visibleTypeCounts.get(visible[index].tileType) >= 2,
  ).length;
  const mainPileMoves = traits.filter((trait) => trait.isMainPile).length;
  const bufferMoves = traits.filter((trait) => trait.isBuffer).length;
  const avgUnlocks =
    traits.reduce((total, trait) => total + trait.unlocks, 0) / Math.max(1, traits.length);
  const layerCounts = Object.values(state.tilesById).reduce((counts, tile) => {
    counts[tile.layer] = (counts[tile.layer] ?? 0) + 1;
    return counts;
  }, {});
  const maxLayer = Math.max(...Object.keys(layerCounts).map(Number));

  const safeRatio = safeMoves / Math.max(1, visible.length);
  const visibleTypeRatio = visibleTypeCount / Math.max(1, visible.length);
  const bufferRatio = bufferMoves / Math.max(1, visible.length);
  const score = Math.round(
    Math.min(
      100,
      Math.max(
        0,
        45 +
          maxLayer * 1.1 +
          visibleTypeRatio * 18 -
          visiblePairTypes * 1.6 -
          visibleTripleTypes * 2.8 +
          bufferRatio * 8 -
          safeRatio * 28 -
          avgUnlocks * 2,
      ),
    ),
  );

  return {
    score,
    visibleCount: visible.length,
    visibleTypeCount,
    visiblePairTypes,
    visibleTripleTypes,
    safeMoves,
    mainPileMoves,
    bufferMoves,
    avgUnlocks: Number(avgUnlocks.toFixed(2)),
    maxLayer,
    totalTiles: Object.keys(state.tilesById).length,
  };
}

export function runDifficultyRollouts(baseState, options = {}) {
  const trials = options.trials ?? 32;
  const maxSteps = options.maxSteps ?? 180;
  const seed = options.seed ?? 900071;
  const results = [];

  for (let trial = 0; trial < trials; trial += 1) {
    const random = makeRandom(seed + trial * 9973);
    const state = cloneLevelState(baseState);
    let peakSlotTypes = 0;
    let bufferPicked = 0;
    let mainPilePicked = 0;
    let steps = 0;

    while (state.result === "playing" && steps < maxSteps) {
      const slotTypes = getSlotCounts(state).size;
      peakSlotTypes = Math.max(peakSlotTypes, slotTypes);

      const visible = getVisibleTiles(state);
      if (!visible.length) break;

      const ranked = visible
        .map((tile) => ({
          tile,
          score: scoreRolloutMove(state, tile, random),
        }))
        .sort((left, right) => right.score - left.score);

      const pickPool = ranked.slice(0, Math.min(4, ranked.length));
      const chosen = pickPool[Math.floor(random() * pickPool.length)].tile;
      if (chosen.moldType === 1) mainPilePicked += 1;
      if (chosen.moldType === 2 || chosen.moldType === 3) bufferPicked += 1;
      selectTile(state, chosen.blockId);

      const removeLimit = state.powerupLimits?.removeThree ?? 1;
      if (
        state.result === "lose" &&
        state.usedPowerups.removeThree < removeLimit &&
        state.slotTileIds.length >= 3
      ) {
        applyRemoveThree(state);
      }

      steps += 1;
    }

    results.push({
      result: state.result,
      removed: state.removedTileIds.length,
      steps,
      peakSlotTypes,
      bufferPicked,
      mainPilePicked,
      failureReason:
        state.result === "win" ? "通关" : diagnoseFailure(state, peakSlotTypes, bufferPicked),
    });
  }

  const avgRemoved =
    results.reduce((total, result) => total + result.removed, 0) / Math.max(1, results.length);
  const bestRemoved = Math.max(...results.map((result) => result.removed));
  const winCount = results.filter((result) => result.result === "win").length;
  const loseCount = results.filter((result) => result.result === "lose").length;
  const avgPeakSlotTypes =
    results.reduce((total, result) => total + result.peakSlotTypes, 0) /
    Math.max(1, results.length);
  const avgBufferPicked =
    results.reduce((total, result) => total + result.bufferPicked, 0) /
    Math.max(1, results.length);
  const failureReasons = results.reduce((counts, result) => {
    counts[result.failureReason] = (counts[result.failureReason] ?? 0) + 1;
    return counts;
  }, {});
  const primaryFailureReason = Object.entries(failureReasons).sort(
    (left, right) => right[1] - left[1],
  )[0]?.[0] ?? "无";

  return {
    trials,
    avgRemoved: Number(avgRemoved.toFixed(1)),
    bestRemoved,
    winCount,
    loseCount,
    avgPeakSlotTypes: Number(avgPeakSlotTypes.toFixed(2)),
    avgBufferPicked: Number(avgBufferPicked.toFixed(1)),
    primaryFailureReason,
    failureReasons,
    results,
  };
}

export function compareSeeds(levelJson, occlusionJson, options = {}) {
  const baseSeed = options.baseSeed ?? 900071;
  const seedCount = options.seedCount ?? 18;
  const trialsPerSeed = options.trialsPerSeed ?? 8;
  const maxSteps = options.maxSteps ?? 120;
  const rows = [];

  for (let index = 0; index < seedCount; index += 1) {
    const seed = baseSeed + index;
    const state = loadLevel(levelJson, occlusionJson, seed);
    const staticData = analyzeStaticDifficulty(state);
    const rollout = runDifficultyRollouts(state, {
      trials: trialsPerSeed,
      maxSteps,
      seed,
    });
    rows.push({
      seed,
      openingScore: staticData.score,
      avgRemoved: rollout.avgRemoved,
      bestRemoved: rollout.bestRemoved,
      loseCount: rollout.loseCount,
      primaryFailureReason: rollout.primaryFailureReason,
    });
  }

  rows.sort((left, right) => {
    if (right.avgRemoved !== left.avgRemoved) return right.avgRemoved - left.avgRemoved;
    return right.bestRemoved - left.bestRemoved;
  });

  return {
    seedCount,
    trialsPerSeed,
    bestSeeds: rows.slice(0, 5),
    worstSeeds: rows.slice(-5).reverse(),
  };
}
