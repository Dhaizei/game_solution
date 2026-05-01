import {
  applyRemoveThree,
  applyShuffleTypes,
  applyUndo,
  cloneLevelState,
  getLayerCounts,
  getTileColor,
  getTileDebugInfo,
  getTileImage,
  getTileLabel,
  getTypeCounts,
  getVisibleTiles,
  loadLevel,
  restoreStashTile,
  selectTile,
} from "./game-core.mjs";
import { analyzeStaticDifficulty, compareSeeds, runDifficultyRollouts } from "./difficulty.mjs";
import { describeAction, solveLevel } from "./solver.mjs";
import { LEVEL_900071, OCCLUSION_900071 } from "./data/900071-data.mjs";

const DATA_PATHS = {
  level: "./data/900071.json",
  occlusion: "./data/900071-occlusion.json",
};

const boardFrameElement = document.querySelector("#board-frame");
const boardElement = document.querySelector("#board");
const stashElement = document.querySelector("#stash");
const slotElement = document.querySelector("#slot");
const summaryElement = document.querySelector("#summary");
const difficultySummaryElement = document.querySelector("#difficulty-summary");
const difficultyNoteElement = document.querySelector("#difficulty-note");
const visibleListElement = document.querySelector("#visible-list");
const layerListElement = document.querySelector("#layer-list");
const typeListElement = document.querySelector("#type-list");
const inspectorElement = document.querySelector("#inspector");
const statusTextElement = document.querySelector("#status-text");
const slotCaptionElement = document.querySelector("#slot-caption");
const projectionButtons = document.querySelectorAll(".projection-button");
const modeButtons = document.querySelectorAll(".mode-button");
const restartButton = document.querySelector("#restart-button");
const seedButton = document.querySelector("#seed-button");
const undoButton = document.querySelector("#undo-button");
const removeThreeButton = document.querySelector("#remove-three-button");
const shuffleButton = document.querySelector("#shuffle-button");
const solveButton = document.querySelector("#solve-button");
const replayButton = document.querySelector("#replay-button");
const replayPrevButton = document.querySelector("#replay-prev-button");
const replayStepButton = document.querySelector("#replay-step-button");
const replayResetButton = document.querySelector("#replay-reset-button");
const replaySpeedInput = document.querySelector("#replay-speed");
const replaySpeedLabel = document.querySelector("#replay-speed-label");
const replayStatusElement = document.querySelector("#replay-status");
const boardReplayHudElement = document.querySelector("#board-replay-hud");
const boardReplayStepElement = document.querySelector("#board-replay-step");
const boardReplayNextElement = document.querySelector("#board-replay-next");
const boardReplayPrevButton = document.querySelector("#board-replay-prev-button");
const boardReplayNextButton = document.querySelector("#board-replay-next-button");

const uiState = {
  renderMode: "normal",
  projectionMode: "flat",
  inspectedTileId: null,
  seed: 900071,
  solving: false,
  solutionActions: [],
  solutionMeta: null,
  replay: {
    active: false,
    playing: false,
    index: 0,
    delay: 140,
    timerId: null,
  },
  difficulty: {
    static: null,
    rollout: null,
    seedCompare: null,
    loading: false,
  },
};

let levelJson;
let occlusionJson;
let state;
let solverWorker;
let solverRequestId = 0;
let difficultyRequestId = 0;
let seedCompareRequestId = 0;
let lastRightClickReplayAt = 0;

function nextFrame() {
  return new Promise((resolve) => {
    window.requestAnimationFrame(() => resolve());
  });
}

function buildSeed() {
  return Math.floor(Math.random() * 1_000_000_000);
}

async function fetchJson(path) {
  const response = await fetch(path);
  if (!response.ok) {
    throw new Error(`Failed to load ${path}`);
  }
  return response.json();
}

async function fetchOptionalJson(path) {
  try {
    const response = await fetch(path);
    if (response.status === 404) return null;
    if (!response.ok) {
      throw new Error(`Failed to load ${path}`);
    }
    return await response.json();
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

async function loadLevelData() {
  try {
    const fetchedLevel = await fetchJson(DATA_PATHS.level);
    const fetchedOcclusion = await fetchOptionalJson(DATA_PATHS.occlusion);
    return [fetchedLevel, fetchedOcclusion];
  } catch (error) {
    if (window.location.protocol === "file:" || error instanceof TypeError) {
      return [LEVEL_900071, OCCLUSION_900071];
    }
    throw error;
  }
}

function clearReplayTimer() {
  if (uiState.replay.timerId != null) {
    window.clearTimeout(uiState.replay.timerId);
    uiState.replay.timerId = null;
  }
}

function resetReplayState() {
  clearReplayTimer();
  uiState.replay.active = false;
  uiState.replay.playing = false;
  uiState.replay.index = 0;
}

function initLevel(seed = uiState.seed) {
  resetReplayState();
  uiState.seed = seed;
  state = loadLevel(levelJson, occlusionJson, seed);
  uiState.inspectedTileId = null;
  uiState.solving = false;
  uiState.solutionActions = [];
  uiState.solutionMeta = null;
  updateDifficulty();
  render();
}

function updateDifficulty() {
  uiState.difficulty.static = analyzeStaticDifficulty(state);
  uiState.difficulty.rollout = null;
  uiState.difficulty.seedCompare = null;
  uiState.difficulty.loading = true;
  difficultyRequestId += 1;
  postSolverMessage({
    type: "analyzeDifficulty",
    requestId: difficultyRequestId,
    state: cloneLevelState(state),
  });
  seedCompareRequestId += 1;
  postSolverMessage({
    type: "compareSeeds",
    requestId: seedCompareRequestId,
    state: cloneLevelState(state),
    levelJson,
    occlusionJson,
  });
}

function resetForReplay() {
  state = loadLevel(levelJson, occlusionJson, uiState.seed);
  uiState.inspectedTileId = null;
}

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

function applyReplayAction(action) {
  if (action.kind === "pick" || action.kind === "restore") {
    uiState.inspectedTileId = action.tileId;
  }
  applyActionToState(state, action);
}

function pauseReplay() {
  clearReplayTimer();
  uiState.replay.playing = false;
}

function ensureReplayStarted() {
  if (uiState.replay.active) return;
  resetForReplay();
  uiState.replay.active = true;
  uiState.replay.index = 0;
}

function finishReplayIfNeeded() {
  if (
    uiState.replay.index >= uiState.solutionActions.length ||
    state.result !== "playing"
  ) {
    pauseReplay();
    return true;
  }
  return false;
}

function scheduleReplayTick() {
  clearReplayTimer();
  if (!uiState.replay.playing || finishReplayIfNeeded()) {
    render();
    return;
  }

  uiState.replay.timerId = window.setTimeout(() => {
    const action = uiState.solutionActions[uiState.replay.index];
    if (!action) {
      pauseReplay();
      render();
      return;
    }

    applyReplayAction(action);
    uiState.replay.index += 1;
    render();
    scheduleReplayTick();
  }, uiState.replay.delay);
}

function toggleReplayPlayback() {
  if (!uiState.solutionActions.length || uiState.solving) return;
  if (uiState.replay.playing) {
    pauseReplay();
    render();
    return;
  }

  if (
    !uiState.replay.active ||
    uiState.replay.index >= uiState.solutionActions.length ||
    state.result !== "playing"
  ) {
    resetForReplay();
    uiState.replay.active = true;
    uiState.replay.index = 0;
  }

  uiState.replay.playing = true;
  render();
  scheduleReplayTick();
}

function jumpReplayTo(stepIndex) {
  if (!uiState.solutionActions.length || uiState.solving) return;
  pauseReplay();
  const nextIndex = Math.max(0, Math.min(stepIndex, uiState.solutionActions.length));
  resetForReplay();
  uiState.replay.active = true;
  uiState.replay.index = 0;

  for (let index = 0; index < nextIndex; index += 1) {
    applyReplayAction(uiState.solutionActions[index]);
    uiState.replay.index = index + 1;
  }

  render();
}

function stepReplayForward() {
  if (!uiState.solutionActions.length || uiState.solving) return;
  ensureReplayStarted();
  pauseReplay();
  if (finishReplayIfNeeded()) {
    render();
    return;
  }

  applyReplayAction(uiState.solutionActions[uiState.replay.index]);
  uiState.replay.index += 1;
  render();
}

function stepReplayBackward() {
  if (!uiState.solutionActions.length || uiState.solving || uiState.replay.index <= 0) return;
  jumpReplayTo(uiState.replay.index - 1);
}

function canUseReplayMouseShortcut() {
  return uiState.solutionActions.length > 0 && !uiState.solving;
}

function isInsideBoardSidePanel(event) {
  return Boolean(event.target.closest?.(".board-side-panel"));
}

function runReplayRightClickShortcut(event) {
  if (!canUseReplayMouseShortcut()) return;
  event.preventDefault();
  event.stopPropagation();

  const now = Date.now();
  if (now - lastRightClickReplayAt < 180) return;
  lastRightClickReplayAt = now;
  stepReplayForward();
}

function handleReplayLeftClick(event) {
  if (
    !canUseReplayMouseShortcut() ||
    !uiState.replay.active ||
    isInsideBoardSidePanel(event)
  ) {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  stepReplayBackward();
}

function handleReplayMouseDown(event) {
  if (event.button !== 2) return;
  runReplayRightClickShortcut(event);
}

function handleReplayPointerDown(event) {
  if (event.button !== 2 && event.buttons !== 2) return;
  runReplayRightClickShortcut(event);
}

function handleReplayAuxClick(event) {
  if (event.button !== 2) return;
  runReplayRightClickShortcut(event);
}

function handleReplayContextMenu(event) {
  if (!canUseReplayMouseShortcut()) return;
  runReplayRightClickShortcut(event);
}

function handleReplayKeyDown(event) {
  if (!canUseReplayMouseShortcut()) return;
  if (event.target.closest?.("input, textarea, select, button")) return;
  if (event.key === "ArrowRight") {
    event.preventDefault();
    stepReplayForward();
  } else if (event.key === "ArrowLeft") {
    event.preventDefault();
    stepReplayBackward();
  }
}

function resetReplayToStart() {
  if (!uiState.solutionActions.length || uiState.solving) return;
  pauseReplay();
  resetForReplay();
  uiState.replay.active = true;
  uiState.replay.index = 0;
  render();
}

async function runSolver() {
  resetReplayState();
  uiState.solving = true;
  uiState.solutionActions = [];
  uiState.solutionMeta = {
    status: "自动求解中：正在搜索候选路径。",
  };
  render();
  await nextFrame();
  await new Promise((resolve) => window.setTimeout(resolve, 0));

  solverRequestId += 1;
  const requestId = solverRequestId;
  postSolverMessage({
    type: "solve",
    requestId,
    state: cloneLevelState(state),
  });
}

function ensureSolverWorker() {
  if (solverWorker !== undefined) return;

  if (window.location.protocol === "file:") {
    solverWorker = null;
    return;
  }

  try {
    solverWorker = new Worker("./solver-worker.js", { type: "module" });
    solverWorker.addEventListener("message", (event) => {
      handleWorkerMessageData(event.data ?? {});
    });
  } catch (error) {
    solverWorker = null;
  }
}

function handleWorkerMessageData(data) {
  const { type, requestId, progress, rounds, payload } = data;
  if (type === "difficultyResult") {
    if (requestId !== difficultyRequestId) return;
    uiState.difficulty.rollout = payload;
    uiState.difficulty.loading = false;
    render();
    return;
  }

  if (type === "seedCompareResult") {
    if (requestId !== seedCompareRequestId) return;
    uiState.difficulty.seedCompare = payload;
    render();
    return;
  }

  if (requestId !== solverRequestId) return;

  if (type === "progress") {
    uiState.solutionMeta = {
      status: `第 ${rounds} 轮搜索中：深度 ${progress.depth}，frontier ${progress.frontier}，当前最好已消 ${progress.bestRemoved}`,
    };
    render();
    return;
  }

  if (type === "result") {
    uiState.solving = false;
    uiState.solutionActions = payload.actions;
    resetReplayState();
    uiState.solutionMeta = {
      status:
        payload.result === "win"
          ? `已找到完整通关路径，共 ${payload.actions.length} 步`
          : payload.result === "lose"
            ? `已自动推演到失败局面，共 ${payload.actions.length} 步，已消 ${payload.removed}`
            : payload.stalled
              ? `自动接力搜索已卡住：共 ${payload.actions.length} 步，当前已消 ${payload.removed}`
              : `自动接力搜索结束：共 ${payload.actions.length} 步，当前已消 ${payload.removed}`,
      preview: payload.actions.slice(0, 8).map(describeAction),
    };
    render();
  }
}

function postSolverMessage(message) {
  if (solverWorker) {
    solverWorker.postMessage(message);
    return;
  }

  window.setTimeout(() => {
    runLocalSolverTask(message).catch((error) => {
      if (message.type === "solve") {
        uiState.solving = false;
        uiState.solutionMeta = {
          status: `自动求解失败：${error.message}`,
        };
        render();
      }
    });
  }, 0);
}

async function runLocalSolverTask(message) {
  const { type, requestId } = message;
  if (type === "analyzeDifficulty") {
    const payload = runDifficultyRollouts(message.state, {
      trials: 36,
      maxSteps: 180,
      seed: message.state.rngSeed,
    });
    handleWorkerMessageData({
      type: "difficultyResult",
      requestId,
      payload,
    });
    return;
  }

  if (type === "compareSeeds") {
    const payload = compareSeeds(message.levelJson, message.occlusionJson, {
      baseSeed: message.state.rngSeed,
      seedCount: 18,
      trialsPerSeed: 8,
      maxSteps: 120,
    });
    handleWorkerMessageData({
      type: "seedCompareResult",
      requestId,
      payload,
    });
    return;
  }

  if (type !== "solve") return;

  const simulatedState = message.state;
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
      handleWorkerMessageData({
        type: "progress",
        requestId,
        rounds: progress.round,
        progress,
      });
      await nextFrame();
    },
  });

  for (const action of result.actions) {
    applyActionToState(simulatedState, action);
    if (simulatedState.result !== "playing") break;
  }

  handleWorkerMessageData({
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
}

function boardMetrics() {
  const tiles = Object.values(state.tilesById);
  const minX = Math.min(...tiles.map((tile) => tile.x));
  const maxX = Math.max(...tiles.map((tile) => tile.x));
  const minY = Math.min(...tiles.map((tile) => tile.y));
  const maxY = Math.max(...tiles.map((tile) => tile.y));
  const scaleX = 11;
  const scaleY = 8;
  const lift = uiState.projectionMode === "stack" ? 8 : 0;
  const layerDrift = uiState.projectionMode === "stack" ? 2 : 0;
  const topPadding = uiState.projectionMode === "stack" ? 112 : 34;
  const gameplayWidth =
    (maxX - minX) * scaleX +
    120 +
    (uiState.projectionMode === "stack" ? 46 : 0);
  const rightControlLaneWidth = 350;
  const frameInnerWidth = Math.max(0, boardFrameElement.clientWidth - 32);
  return {
    minX,
    minY,
    scaleX,
    scaleY,
    lift,
    layerDrift,
    topPadding,
    width: Math.max(gameplayWidth + rightControlLaneWidth, frameInnerWidth),
    height:
      (maxY - minY) * scaleY +
      (uiState.projectionMode === "stack" ? 220 : 130),
  };
}

function renderBoard() {
  const metrics = boardMetrics();
  boardElement.style.width = `${metrics.width}px`;
  boardElement.style.height = `${metrics.height}px`;
  boardElement.classList.toggle("is-flat-projection", uiState.projectionMode === "flat");
  boardElement.classList.toggle("is-stack-projection", uiState.projectionMode === "stack");
  boardElement.innerHTML = "";

  const tiles = Object.values(state.tilesById)
    .filter((tile) => tile.state === "board")
    .sort((left, right) => {
      if (left.layer !== right.layer) return left.layer - right.layer;
      if (left.y !== right.y) return left.y - right.y;
      return left.x - right.x;
    });

  for (const tile of tiles) {
    const button = document.createElement("button");
    const replayLocked = uiState.replay.active;
    const uncovered = tile.remainingCoverCount === 0 && state.result === "playing";
    const clickable = uncovered && !replayLocked;
    const nextAction = uiState.solutionActions[uiState.replay.index];
    const isNextReplayTile =
      uiState.replay.active && nextAction?.kind === "pick" && nextAction.tileId === tile.blockId;
    const left = (tile.x - metrics.minX) * metrics.scaleX + tile.layer * metrics.layerDrift;
    const top =
      (tile.y - metrics.minY) * metrics.scaleY -
      tile.layer * metrics.lift +
      metrics.topPadding;
    const label = getTileLabel(tile.tileType);

    button.type = "button";
    button.className = "tile";
    if (uiState.renderMode === "normal") button.classList.add("is-normal-view");
    if (!uncovered) button.classList.add("is-hidden");
    if (uiState.renderMode === "clickable" && clickable) button.classList.add("is-clickable");
    if (uiState.inspectedTileId === tile.blockId) button.classList.add("is-inspected");
    if (isNextReplayTile) button.classList.add("is-next-step");
    button.style.left = `${left}px`;
    button.style.top = `${top}px`;
    button.style.zIndex = String(tile.layer * 100 + tile.y);
    button.style.setProperty("--tile-accent", getTileColor(tile.tileType));
    button.style.background = `linear-gradient(180deg, rgba(255,255,255,0.98), ${getTileColor(tile.tileType)})`;

    const modeBody =
      uiState.renderMode === "layer"
        ? `L${tile.layer}`
        : uiState.renderMode === "cover"
          ? `C${tile.remainingCoverCount}`
          : label;

    button.innerHTML = `
      <div class="tile-face">
        <img class="tile-art" src="${getTileImage(tile.tileType)}" alt="${label}" draggable="false">
        <div class="tile-topline">
          <span>#${tile.blockId}</span>
          <span>M${tile.moldType}</span>
        </div>
        <div class="tile-label${uiState.renderMode === "normal" ? "" : " is-debug-label"}">${modeBody}</div>
        <div class="tile-footer">${
          replayLocked && tile.remainingCoverCount === 0
            ? "回放中"
            : clickable
              ? "可点"
              : "遮挡中"
        }</div>
      </div>
    `;

    button.addEventListener("click", () => {
      uiState.inspectedTileId = tile.blockId;
      if (clickable) {
        selectTile(state, tile.blockId);
      }
      render();
    });

    boardElement.appendChild(button);
  }
}

function renderTray(target, tileIds, options = {}) {
  const { restore = false } = options;
  target.innerHTML = "";
  for (const tileId of tileIds) {
    const tile = state.tilesById[tileId];
    const canRestore = restore && !uiState.replay.active;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "tray-tile";
    button.classList.add("is-normal-view");
    button.style.setProperty("--tile-accent", getTileColor(tile.tileType));
    button.style.background = `linear-gradient(180deg, rgba(255,255,255,0.98), ${getTileColor(tile.tileType)})`;
    if (!canRestore) button.disabled = true;
    button.innerHTML = `
      <div class="tile-face">
        <img class="tile-art" src="${getTileImage(tile.tileType)}" alt="${getTileLabel(tile.tileType)}" draggable="false">
        <div class="tile-topline">
          <span>#${tile.blockId}</span>
          <span>L${tile.layer}</span>
        </div>
        <div class="tile-label">${getTileLabel(tile.tileType)}</div>
        <div class="tile-footer">${
          restore ? (canRestore ? "点击放回" : "回放锁定") : "槽位中"
        }</div>
      </div>
    `;

    if (canRestore) {
      button.addEventListener("click", () => {
        uiState.inspectedTileId = tile.blockId;
        restoreStashTile(state, tileId);
        render();
      });
    } else {
      button.addEventListener("click", () => {
        uiState.inspectedTileId = tile.blockId;
        render();
      });
    }

    target.appendChild(button);
  }
}

function renderSummary() {
  const living = Object.values(state.tilesById).length - state.removedTileIds.length;
  const cards = [
    ["种子", uiState.seed],
    ["剩余块", living],
    ["可点击", state.visibleTileIds.length],
    ["槽位", `${state.slotTileIds.length}/7`],
    ["暂存区", state.stashTileIds.length],
    ["已消除", state.removedTileIds.length],
  ];

  summaryElement.innerHTML = cards
    .map(
      ([label, value]) => `
        <div class="stat-card">
          <div class="stat-label">${label}</div>
          <div class="stat-value">${value}</div>
        </div>
      `,
    )
    .join("");
}

function renderDifficulty() {
  const staticData = uiState.difficulty.static;
  const rollout = uiState.difficulty.rollout;
  const seedCompare = uiState.difficulty.seedCompare;
  if (!staticData) {
    difficultySummaryElement.innerHTML = "";
    difficultyNoteElement.textContent = "";
    return;
  }

  const rolloutDifficulty = rollout
    ? Math.round(
        Math.min(
          100,
          35 +
            (rollout.loseCount / Math.max(1, rollout.trials)) * 25 +
            (1 - rollout.avgRemoved / Math.max(1, staticData.totalTiles)) * 40 +
            Math.max(0, rollout.avgPeakSlotTypes - 3) * 5,
        ),
      )
    : null;

  const cards = [
    ["开局压力", `${staticData.score}/100`],
    ["安全步", `${staticData.safeMoves}/${staticData.visibleCount}`],
    ["可见花色", staticData.visibleTypeCount],
    ["平均解锁", staticData.avgUnlocks],
  ];

  if (rollout) {
    cards.push(["模拟难度", `${rolloutDifficulty}/100`]);
    cards.push(["平均已消", rollout.avgRemoved]);
    cards.push(["最好已消", rollout.bestRemoved]);
    cards.push(["峰值杂色", rollout.avgPeakSlotTypes]);
    cards.push(["失败次数", `${rollout.loseCount}/${rollout.trials}`]);
    cards.push(["主要死因", rollout.primaryFailureReason]);
  } else {
    cards.push(["模拟", uiState.difficulty.loading ? "计算中" : "等待"]);
  }

  difficultySummaryElement.innerHTML = cards
    .map(
      ([label, value]) => `
        <div class="stat-card">
          <div class="stat-label">${label}</div>
          <div class="stat-value">${value}</div>
        </div>
      `,
    )
    .join("");

  const notes = [];
  if (staticData.safeMoves < Math.ceil(staticData.visibleCount * 0.35)) {
    notes.push("开局安全步偏少");
  }
  if (staticData.visibleTypeCount > Math.ceil(staticData.visibleCount * 0.5)) {
    notes.push("可见面花色偏散");
  }
  if (staticData.visibleTripleTypes === 0) {
    notes.push("开局无直接三消组");
  }
  if (rollout?.avgPeakSlotTypes >= 5) {
    notes.push("模拟中槽位杂色峰值偏高");
  }
  if (rollout && rollout.avgRemoved < staticData.totalTiles * 0.35) {
    notes.push("轻量策略推进深度偏浅");
  }
  if (rollout && staticData.score < 35 && rolloutDifficulty >= 80) {
    notes.push("开局不紧，但中后段很容易崩");
  }
  const seedText = seedCompare
    ? `最好 seed ${seedCompare.bestSeeds[0].seed} 平均已消 ${seedCompare.bestSeeds[0].avgRemoved}；最差 seed ${seedCompare.worstSeeds[0].seed} 平均已消 ${seedCompare.worstSeeds[0].avgRemoved}`
    : "seed 对比计算中";
  const reasonText = rollout
    ? Object.entries(rollout.failureReasons)
        .sort((left, right) => right[1] - left[1])
        .map(([reason, count]) => `${reason} ${count}`)
        .join("，")
    : "失败原因计算中";
  difficultyNoteElement.innerHTML = `
    <p>${notes.length ? notes.join("，") : "当前指标相对均衡"}</p>
    <p>${reasonText}</p>
    <p>${seedText}</p>
  `;
}

function renderLists() {
  visibleListElement.innerHTML = getVisibleTiles(state)
    .map(
      (tile) =>
        `<li>#${tile.blockId} · ${getTileLabel(tile.tileType)} · L${tile.layer} · (${tile.x}, ${tile.y})</li>`,
    )
    .join("");

  const layerCounts = getLayerCounts(state);
  layerListElement.innerHTML = Object.entries(layerCounts)
    .sort((left, right) => Number(left[0]) - Number(right[0]))
    .map(([layer, count]) => `<li>Layer ${layer}: ${count}</li>`)
    .join("");

  const typeCounts = getTypeCounts(state);
  typeListElement.innerHTML = Object.entries(typeCounts)
    .sort((left, right) => Number(left[0]) - Number(right[0]))
    .map(([type, count]) => `<li>${getTileLabel(Number(type))}: ${count}</li>`)
    .join("");
}

function renderInspector() {
  if (uiState.inspectedTileId == null) {
    const preview = uiState.solutionMeta?.preview?.length
      ? `<p><strong>解法预览:</strong> ${uiState.solutionMeta.preview.join(" / ")}</p>`
      : "";
    inspectorElement.innerHTML = `<p>点击任意牌查看 blockId、层数和遮挡关系。</p>${preview}`;
    return;
  }
  const info = getTileDebugInfo(state, uiState.inspectedTileId);
  if (!info) {
    inspectorElement.innerHTML = "<p>当前未找到该牌。</p>";
    return;
  }

  inspectorElement.innerHTML = `
    <p><strong>blockId:</strong> ${info.blockId}</p>
    <p><strong>tileType:</strong> ${getTileLabel(info.tileType)}</p>
    <p><strong>layer:</strong> ${info.layer}</p>
    <p><strong>position:</strong> (${info.x}, ${info.y})</p>
    <p><strong>moldType:</strong> ${info.moldType}</p>
    <p><strong>state:</strong> ${info.state}</p>
    <p><strong>coveredBy:</strong> ${info.coveredBy.length ? info.coveredBy.join(", ") : "无遮挡"}</p>
    <p><strong>covers:</strong> ${info.covers.length ? info.covers.join(", ") : "无下压"}</p>
  `;
}

function renderBoardReplayHud() {
  const actionCount = uiState.solutionActions.length;
  const hasSolution = actionCount > 0;
  const replay = uiState.replay;
  const nextAction = hasSolution ? uiState.solutionActions[replay.index] : null;

  boardReplayHudElement.classList.toggle("is-hidden", uiState.solving || !hasSolution);
  if (!hasSolution) {
    boardReplayStepElement.textContent = "0/0";
    boardReplayNextElement.textContent = "先自动求解";
    return;
  }

  boardReplayStepElement.textContent = `STEP ${replay.index}/${actionCount}`;
  boardReplayNextElement.textContent = nextAction
    ? describeAction(nextAction)
    : state.result === "win"
      ? "已通关"
      : "已经到达回放末尾";

  boardReplayPrevButton.disabled = uiState.solving || replay.index <= 0;
  boardReplayNextButton.disabled =
    uiState.solving ||
    replay.index >= actionCount ||
    (replay.active && state.result !== "playing");
}

function renderReplayControls() {
  const actionCount = uiState.solutionActions.length;
  const hasSolution = actionCount > 0;
  const replay = uiState.replay;
  const nextAction = hasSolution ? uiState.solutionActions[replay.index] : null;
  const nextText = nextAction ? `下一步：${describeAction(nextAction)}` : "已经到达回放末尾。";

  replayButton.disabled = uiState.solving || !hasSolution;
  replayPrevButton.disabled = uiState.solving || !hasSolution || replay.index <= 0;
  replayStepButton.disabled =
    uiState.solving ||
    !hasSolution ||
    replay.index >= actionCount ||
    (replay.active && state.result !== "playing");
  replayResetButton.disabled = uiState.solving || !hasSolution;
  replaySpeedInput.disabled = uiState.solving || !hasSolution;

  if (replay.playing) {
    replayButton.textContent = "暂停回放";
  } else if (replay.active && replay.index >= actionCount && hasSolution) {
    replayButton.textContent = "重新播放";
  } else if (replay.active && replay.index > 0) {
    replayButton.textContent = "继续回放";
  } else {
    replayButton.textContent = "播放回放";
  }

  replaySpeedInput.value = String(replay.delay);
  replaySpeedLabel.textContent = `${replay.delay}ms`;
  renderBoardReplayHud();

  if (!hasSolution) {
    replayStatusElement.textContent = "先自动求解，再开始回放。";
  } else if (replay.active) {
    replayStatusElement.textContent = `回放 ${
      replay.playing ? "播放中" : "已暂停"
    }：第 ${replay.index}/${actionCount} 步。${nextText} 棋盘右键/双指点按下一步，左键上一步。`;
  } else {
    replayStatusElement.textContent = `已准备好 ${actionCount} 步通关路线，可以播放、单步查看，或在棋盘上右键/双指点按走下一步。`;
  }
}

function renderStatus() {
  if (state.result === "win") {
    statusTextElement.textContent = "通关成功：234 块已全部消除。";
  } else if (state.result === "lose") {
    statusTextElement.textContent = "槽位已满，当前局失败。";
  } else if (uiState.replay.active) {
    statusTextElement.textContent = `可控回放：第 ${uiState.replay.index}/${uiState.solutionActions.length} 步，${uiState.replay.playing ? "播放中" : "已暂停"}。`;
  } else if (uiState.solving) {
    statusTextElement.textContent = uiState.solutionMeta?.status ?? "自动求解中，请稍等。";
  } else if (uiState.solutionMeta?.status) {
    statusTextElement.textContent = uiState.solutionMeta.status;
  } else {
    statusTextElement.textContent =
      "目标关卡结构：1-11 底盘区，12-19 中芯区，20-21 厚平台，22-23 塔尖。";
  }

  slotCaptionElement.textContent = `当前槽位 ${state.slotTileIds.length}/7，开局可点击块应为 38。`;
  removeThreeButton.textContent = `移出 3 张 ${state.usedPowerups.removeThree}/${state.powerupLimits.removeThree}`;
  shuffleButton.textContent = `洗牌 ${state.usedPowerups.shuffle}/${state.powerupLimits.shuffle}`;
  const replayLocked = uiState.replay.active;
  removeThreeButton.disabled =
    replayLocked ||
    state.usedPowerups.removeThree >= state.powerupLimits.removeThree ||
    state.slotTileIds.length < 3;
  shuffleButton.disabled =
    replayLocked ||
    state.usedPowerups.shuffle >= state.powerupLimits.shuffle ||
    state.result !== "playing";
  undoButton.disabled = replayLocked || state.usedPowerups.undo || state.undoStack.length === 0;
  solveButton.disabled = uiState.solving || uiState.replay.playing;
  renderReplayControls();
}

function render() {
  renderBoard();
  renderTray(stashElement, state.stashTileIds, { restore: true });
  renderTray(slotElement, state.slotTileIds);
  renderSummary();
  renderDifficulty();
  renderLists();
  renderInspector();
  renderStatus();
}

function bindEvents() {
  for (const button of projectionButtons) {
    button.addEventListener("click", () => {
      uiState.projectionMode = button.dataset.projection;
      projectionButtons.forEach((item) =>
        item.classList.toggle("is-active", item === button),
      );
      render();
    });
  }

  for (const button of modeButtons) {
    button.addEventListener("click", () => {
      uiState.renderMode = button.dataset.mode;
      modeButtons.forEach((item) => item.classList.toggle("is-active", item === button));
      render();
    });
  }

  restartButton.addEventListener("click", () => initLevel(uiState.seed));
  seedButton.addEventListener("click", () => initLevel(buildSeed()));
  undoButton.addEventListener("click", () => {
    applyUndo(state);
    render();
  });
  removeThreeButton.addEventListener("click", () => {
    applyRemoveThree(state);
    render();
  });
  shuffleButton.addEventListener("click", () => {
    applyShuffleTypes(state);
    render();
  });
  solveButton.addEventListener("click", () => {
    runSolver();
  });
  replayButton.addEventListener("click", () => {
    toggleReplayPlayback();
  });
  replayPrevButton.addEventListener("click", () => {
    stepReplayBackward();
  });
  replayStepButton.addEventListener("click", () => {
    stepReplayForward();
  });
  boardReplayPrevButton.addEventListener("click", () => {
    stepReplayBackward();
  });
  boardReplayNextButton.addEventListener("click", () => {
    stepReplayForward();
  });
  replayResetButton.addEventListener("click", () => {
    resetReplayToStart();
  });
  replaySpeedInput.addEventListener("input", () => {
    uiState.replay.delay = Number(replaySpeedInput.value);
    renderReplayControls();
  });
  boardFrameElement.addEventListener("click", handleReplayLeftClick, true);
  boardFrameElement.addEventListener("mousedown", handleReplayMouseDown, true);
  boardFrameElement.addEventListener("pointerdown", handleReplayPointerDown, true);
  boardFrameElement.addEventListener("auxclick", handleReplayAuxClick, true);
  boardFrameElement.addEventListener("contextmenu", handleReplayContextMenu, true);
  document.addEventListener("contextmenu", handleReplayContextMenu, true);
  document.addEventListener("keydown", handleReplayKeyDown);
}

async function bootstrap() {
  [levelJson, occlusionJson] = await loadLevelData();
  ensureSolverWorker();
  bindEvents();
  initLevel(uiState.seed);
}

bootstrap().catch((error) => {
  statusTextElement.textContent = `加载失败：${error.message}`;
});
