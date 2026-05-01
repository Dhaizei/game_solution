const TILE_COLORS = [
  "#f6c34f",
  "#8dcf69",
  "#fa8f61",
  "#7bc3e8",
  "#d6a1f4",
  "#ffbf86",
  "#a8db72",
  "#f4978e",
  "#8fd6c1",
  "#ffd166",
  "#90caf9",
  "#c3a6ff",
  "#f7b267",
  "#a2d2ff",
  "#b7e4c7",
];

const TILE_IMAGE_PATHS = Array.from(
  { length: 15 },
  (_, index) => `./assets/tile-images/type-${String(index + 1).padStart(2, "0")}.png`,
);

const DEFAULT_OCCLUSION_FOOTPRINT = 4.1;
const DEFAULT_OCCLUSION_MAX_LAYER_GAP = 2;
const DEFAULT_OCCLUSION_SAMPLE_GRID = 6;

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

function toNumberMap(record) {
  const next = {};
  for (const [key, value] of Object.entries(record)) {
    next[Number(key)] = [...value];
  }
  return next;
}

function readLevelTiles(levelJson) {
  const tiles = [];
  for (const [layerKey, layerTiles] of Object.entries(levelJson.levelData)) {
    for (const sourceTile of layerTiles) {
      tiles.push({
        blockId: sourceTile.blockId,
        layer: Number(sourceTile.layerNum ?? layerKey),
        x: Number(sourceTile.rolNum),
        y: Number(sourceTile.rowNum),
        moldType: Number(sourceTile.moldType ?? 1),
      });
    }
  }
  return tiles;
}

function occlusionRect(tile, footprint) {
  const half = footprint / 2;
  return {
    left: tile.x - half,
    right: tile.x + half,
    top: tile.y - half,
    bottom: tile.y + half,
  };
}

function intersectRects(left, right) {
  const area = {
    left: Math.max(left.left, right.left),
    right: Math.min(left.right, right.right),
    top: Math.max(left.top, right.top),
    bottom: Math.min(left.bottom, right.bottom),
  };
  return area.right > area.left && area.bottom > area.top ? area : null;
}

function rectContainsPoint(rect, x, y) {
  return x > rect.left && x < rect.right && y > rect.top && y < rect.bottom;
}

function hasUncoveredContactArea(area, blockerRects, sampleGrid) {
  // A higher tile is a direct blocker if some part of its overlap is not already
  // occupied by an intermediate layer. Sampling works well for the half-step grid
  // used by the original level data while keeping generation simple and fast.
  for (let xIndex = 1; xIndex <= sampleGrid; xIndex += 1) {
    for (let yIndex = 1; yIndex <= sampleGrid; yIndex += 1) {
      const x = area.left + ((area.right - area.left) * xIndex) / (sampleGrid + 1);
      const y = area.top + ((area.bottom - area.top) * yIndex) / (sampleGrid + 1);
      if (!blockerRects.some((rect) => rectContainsPoint(rect, x, y))) {
        return true;
      }
    }
  }
  return false;
}

export function generateOcclusionFromLevel(levelJson, options = {}) {
  const footprint = options.footprint ?? DEFAULT_OCCLUSION_FOOTPRINT;
  const maxLayerGap = options.maxLayerGap ?? DEFAULT_OCCLUSION_MAX_LAYER_GAP;
  const sampleGrid = options.sampleGrid ?? DEFAULT_OCCLUSION_SAMPLE_GRID;
  const tiles = readLevelTiles(levelJson);
  const rectsById = new Map(
    tiles.map((tile) => [tile.blockId, occlusionRect(tile, footprint)]),
  );
  const occlusionMap = {};

  for (const lowerTile of tiles) {
    const coveredBy = [];
    const lowerRect = rectsById.get(lowerTile.blockId);

    for (const upperTile of tiles) {
      const layerGap = upperTile.layer - lowerTile.layer;
      if (layerGap <= 0 || layerGap > maxLayerGap) continue;

      const overlap = intersectRects(lowerRect, rectsById.get(upperTile.blockId));
      if (!overlap) continue;

      const blockerRects = tiles
        .filter(
          (tile) =>
            tile.layer > lowerTile.layer &&
            tile.layer < upperTile.layer &&
            intersectRects(rectsById.get(tile.blockId), overlap),
        )
        .map((tile) => rectsById.get(tile.blockId));

      if (hasUncoveredContactArea(overlap, blockerRects, sampleGrid)) {
        coveredBy.push(upperTile);
      }
    }

    if (coveredBy.length > 0) {
      occlusionMap[lowerTile.blockId] = coveredBy
        .sort((left, right) => {
          if (left.layer !== right.layer) return left.layer - right.layer;
          if (left.y !== right.y) return left.y - right.y;
          if (left.x !== right.x) return left.x - right.x;
          return left.blockId - right.blockId;
        })
        .map((tile) => tile.blockId);
    }
  }

  return Object.fromEntries(
    Object.entries(occlusionMap).sort(
      ([left], [right]) => Number(left) - Number(right),
    ),
  );
}

function buildTileTypePool(blockTypeData) {
  const pool = [];
  const entries = Object.entries(blockTypeData).sort(
    ([left], [right]) => Number(left) - Number(right),
  );

  for (const [type, groupCount] of entries) {
    for (let index = 0; index < groupCount * 3; index += 1) {
      pool.push(Number(type));
    }
  }

  return pool;
}

function buildTiles(levelJson, occlusionJson, seed) {
  const orderedTiles = [];
  const tilesByLayer = {};
  const coversMap = {};
  const coveredByMap = toNumberMap(occlusionJson ?? generateOcclusionFromLevel(levelJson));
  const typePool = shuffle(buildTileTypePool(levelJson.blockTypeData), seed);

  for (const [layerKey, layerTiles] of Object.entries(levelJson.levelData)) {
    const layer = Number(layerKey);
    const sorted = [...layerTiles].sort((left, right) => {
      if (left.rowNum !== right.rowNum) return left.rowNum - right.rowNum;
      return left.rolNum - right.rolNum;
    });
    tilesByLayer[layer] = sorted.map((tile) => tile.blockId);
    orderedTiles.push(
      ...sorted.map((tile) => ({
        ...tile,
        layerNum: Number(tile.layerNum ?? layer),
      })),
    );
  }

  if (orderedTiles.length !== typePool.length) {
    throw new Error(
      `Tile count mismatch: positions=${orderedTiles.length}, types=${typePool.length}`,
    );
  }

  const tilesById = {};
  orderedTiles.forEach((sourceTile, index) => {
    const coveredBy = coveredByMap[sourceTile.blockId] ?? [];
    tilesById[sourceTile.blockId] = {
      blockId: sourceTile.blockId,
      tileType: typePool[index],
      layer: sourceTile.layerNum,
      x: sourceTile.rolNum,
      y: sourceTile.rowNum,
      moldType: sourceTile.moldType,
      coveredBy: [...coveredBy],
      remainingCoverCount: coveredBy.length,
      state: "board",
    };
  });

  for (const [lowerIdText, upperIds] of Object.entries(coveredByMap)) {
    const lowerId = Number(lowerIdText);
    for (const upperId of upperIds) {
      if (!tilesById[upperId]) {
        throw new Error(`Unknown upper blockId ${upperId} in occlusion map`);
      }
      if (!coversMap[upperId]) coversMap[upperId] = [];
      coversMap[upperId].push(lowerId);
    }
  }

  return {
    tilesById,
    tilesByLayer,
    coversMap,
  };
}

function computeVisibleTileIds(state) {
  return Object.values(state.tilesById)
    .filter((tile) => tile.state === "board" && tile.remainingCoverCount === 0)
    .map((tile) => tile.blockId)
    .sort((left, right) => {
      const tileLeft = state.tilesById[left];
      const tileRight = state.tilesById[right];
      if (tileLeft.layer !== tileRight.layer) return tileLeft.layer - tileRight.layer;
      if (tileLeft.y !== tileRight.y) return tileLeft.y - tileRight.y;
      return tileLeft.x - tileRight.x;
    });
}

function recomputeDerivedState(state) {
  state.visibleTileIds = computeVisibleTileIds(state);
  state.removedTileIds = Object.values(state.tilesById)
    .filter((tile) => tile.state === "removed")
    .map((tile) => tile.blockId);
  return state;
}

function cloneStateSnapshot(state) {
  return {
    tilesById: structuredClone(state.tilesById),
    slotTileIds: [...state.slotTileIds],
    stashTileIds: [...state.stashTileIds],
    removedTileIds: [...state.removedTileIds],
    visibleTileIds: [...state.visibleTileIds],
    result: state.result,
    usedPowerups: { ...state.usedPowerups },
    powerupLimits: structuredClone(state.powerupLimits),
    rngSeed: state.rngSeed,
    shuffleCount: state.shuffleCount,
  };
}

function restoreStateSnapshot(state, snapshot) {
  state.tilesById = structuredClone(snapshot.tilesById);
  state.slotTileIds = [...snapshot.slotTileIds];
  state.stashTileIds = [...snapshot.stashTileIds];
  state.removedTileIds = [...snapshot.removedTileIds];
  state.visibleTileIds = [...snapshot.visibleTileIds];
  state.result = snapshot.result;
  state.usedPowerups = { ...snapshot.usedPowerups };
  state.powerupLimits = structuredClone(snapshot.powerupLimits);
  state.rngSeed = snapshot.rngSeed;
  state.shuffleCount = snapshot.shuffleCount;
  return state;
}

export function cloneLevelState(state) {
  return {
    levelKey: state.levelKey,
    widthNum: state.widthNum,
    heightNum: state.heightNum,
    blockTypeData: structuredClone(state.blockTypeData),
    tilesById: structuredClone(state.tilesById),
    tilesByLayer: structuredClone(state.tilesByLayer),
    coversMap: structuredClone(state.coversMap),
    slotTileIds: [...state.slotTileIds],
    stashTileIds: [...state.stashTileIds],
    removedTileIds: [...state.removedTileIds],
    visibleTileIds: [...state.visibleTileIds],
    undoStack: structuredClone(state.undoStack),
    result: state.result,
    usedPowerups: structuredClone(state.usedPowerups),
    powerupLimits: structuredClone(state.powerupLimits),
    rngSeed: state.rngSeed,
    shuffleCount: state.shuffleCount,
  };
}

function pushUndoSnapshot(state) {
  state.undoStack.push(cloneStateSnapshot(state));
}

function updateResult(state) {
  if (state.removedTileIds.length === Object.keys(state.tilesById).length) {
    state.result = "win";
    return;
  }
  if (state.slotTileIds.length >= 7) {
    state.result = "lose";
    return;
  }
  state.result = "playing";
}

export function resolveTriples(state) {
  let removedAny = false;
  let keepResolving = true;

  while (keepResolving) {
    keepResolving = false;
    const counts = new Map();
    for (const tileId of state.slotTileIds) {
      const tile = state.tilesById[tileId];
      const bucket = counts.get(tile.tileType) ?? [];
      bucket.push(tileId);
      counts.set(tile.tileType, bucket);
    }

    for (const [, matchingIds] of counts) {
      if (matchingIds.length >= 3) {
        const toRemove = matchingIds.slice(0, 3);
        state.slotTileIds = state.slotTileIds.filter((id) => !toRemove.includes(id));
        for (const tileId of toRemove) {
          state.tilesById[tileId].state = "removed";
        }
        removedAny = true;
        keepResolving = true;
        recomputeDerivedState(state);
        break;
      }
    }
  }

  recomputeDerivedState(state);
  updateResult(state);
  return removedAny;
}

export function getVisibleTiles(state) {
  return state.visibleTileIds.map((tileId) => state.tilesById[tileId]);
}

export function loadLevel(levelJson, occlusionJson, seed = 900071, options = {}) {
  const { tilesById, tilesByLayer, coversMap } = buildTiles(levelJson, occlusionJson, seed);

  const state = {
    levelKey: levelJson.levelKey,
    widthNum: levelJson.widthNum,
    heightNum: levelJson.heightNum,
    blockTypeData: structuredClone(levelJson.blockTypeData),
    tilesById,
    tilesByLayer,
    coversMap,
    slotTileIds: [],
    stashTileIds: [],
    removedTileIds: [],
    visibleTileIds: [],
    undoStack: [],
    result: "playing",
    usedPowerups: {
      undo: false,
      removeThree: 0,
      shuffle: 0,
    },
    powerupLimits: {
      removeThree: options.powerupLimits?.removeThree ?? 2,
      shuffle: options.powerupLimits?.shuffle ?? 1,
    },
    rngSeed: seed,
    shuffleCount: 0,
  };

  return recomputeDerivedState(state);
}

export function selectTile(state, tileId) {
  const tile = state.tilesById[tileId];
  if (!tile || tile.state !== "board" || tile.remainingCoverCount !== 0 || state.result !== "playing") {
    return { ok: false, reason: "tile-not-clickable" };
  }

  pushUndoSnapshot(state);

  tile.state = "slot";
  state.slotTileIds.push(tileId);

  for (const lowerId of state.coversMap[tileId] ?? []) {
    const lowerTile = state.tilesById[lowerId];
    if (lowerTile.state === "board" && lowerTile.remainingCoverCount > 0) {
      lowerTile.remainingCoverCount -= 1;
    }
  }

  recomputeDerivedState(state);
  resolveTriples(state);
  updateResult(state);

  return { ok: true, tileId };
}

export function restoreStashTile(state, tileId) {
  const tile = state.tilesById[tileId];
  if (!tile || tile.state !== "stash" || state.result !== "playing" || state.slotTileIds.length >= 7) {
    return { ok: false, reason: "stash-restore-not-allowed" };
  }

  pushUndoSnapshot(state);
  tile.state = "slot";
  state.stashTileIds = state.stashTileIds.filter((id) => id !== tileId);
  state.slotTileIds.push(tileId);
  resolveTriples(state);
  updateResult(state);
  return { ok: true, tileId };
}

export function applyUndo(state) {
  if (state.usedPowerups.undo || state.undoStack.length === 0) {
    return false;
  }
  const snapshot = state.undoStack.pop();
  restoreStateSnapshot(state, snapshot);
  state.usedPowerups.undo = true;
  return true;
}

export function applyRemoveThree(state) {
  const limit = state.powerupLimits?.removeThree ?? 1;
  if (
    state.usedPowerups.removeThree >= limit ||
    state.slotTileIds.length < 3 ||
    (state.result !== "playing" && state.result !== "lose")
  ) {
    return false;
  }

  pushUndoSnapshot(state);
  const removedFromSlot = state.slotTileIds.splice(0, 3);
  for (const tileId of removedFromSlot) {
    state.tilesById[tileId].state = "stash";
    state.stashTileIds.push(tileId);
  }
  state.usedPowerups.removeThree += 1;
  recomputeDerivedState(state);
  updateResult(state);
  return true;
}

export function applyShuffleTypes(state, seed = state.rngSeed + 101 + state.shuffleCount) {
  const limit = state.powerupLimits?.shuffle ?? 1;
  if (state.usedPowerups.shuffle >= limit || state.result !== "playing") {
    return false;
  }

  pushUndoSnapshot(state);
  const livingTileIds = Object.values(state.tilesById)
    .filter((tile) => tile.state !== "removed")
    .map((tile) => tile.blockId)
    .sort((left, right) => left - right);
  const shuffledTypes = shuffle(
    livingTileIds.map((tileId) => state.tilesById[tileId].tileType),
    seed,
  );

  livingTileIds.forEach((tileId, index) => {
    state.tilesById[tileId].tileType = shuffledTypes[index];
  });

  state.usedPowerups.shuffle += 1;
  state.shuffleCount += 1;
  state.rngSeed = seed;
  recomputeDerivedState(state);
  updateResult(state);
  return true;
}

export function getLayerCounts(state) {
  const counts = {};
  for (const tile of Object.values(state.tilesById)) {
    if (tile.state !== "removed") {
      counts[tile.layer] = (counts[tile.layer] ?? 0) + 1;
    }
  }
  return counts;
}

export function getTypeCounts(state) {
  const counts = {};
  for (const tile of Object.values(state.tilesById)) {
    if (tile.state !== "removed") {
      counts[tile.tileType] = (counts[tile.tileType] ?? 0) + 1;
    }
  }
  return counts;
}

export function getTileDebugInfo(state, tileId) {
  const tile = state.tilesById[tileId];
  if (!tile) return null;
  return {
    ...tile,
    covers: [...(state.coversMap[tileId] ?? [])],
  };
}

export function getTileColor(tileType) {
  return TILE_COLORS[(tileType - 1) % TILE_COLORS.length];
}

export function getTileImage(tileType) {
  return TILE_IMAGE_PATHS[(tileType - 1) % TILE_IMAGE_PATHS.length];
}

export function getTileLabel(tileType) {
  return `T${String(tileType).padStart(2, "0")}`;
}
