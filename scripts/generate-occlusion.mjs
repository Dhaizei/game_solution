import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { generateOcclusionFromLevel } from "../game-core.mjs";

function printUsage() {
  console.log(`Usage:
  node scripts/generate-occlusion.mjs <level.json> --out <occlusion.json>
  node scripts/generate-occlusion.mjs <level.json> --compare <truth-occlusion.json>

Options:
  --out <path>         Write generated occlusion JSON to a file.
  --compare <path>     Compare generated output with a truth occlusion JSON.
  --footprint <num>    Blocking footprint in level coordinate units. Default: 4.1
  --max-gap <num>      Max layer gap to consider as direct cover. Default: 2
  --sample-grid <num>  Interior sample grid per overlap axis. Default: 6`);
}

function takeOption(args, name) {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`Missing value for ${name}`);
  }
  args.splice(index, 2);
  return value;
}

function readNumberOption(args, name) {
  const value = takeOption(args, name);
  if (value == null) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid numeric value for ${name}: ${value}`);
  }
  return parsed;
}

function flattenPairs(occlusionMap) {
  const pairs = new Set();
  for (const [lowerId, upperIds] of Object.entries(occlusionMap)) {
    for (const upperId of upperIds) {
      pairs.add(`${Number(lowerId)}->${Number(upperId)}`);
    }
  }
  return pairs;
}

function getLevelTileIds(levelJson) {
  return Object.values(levelJson.levelData)
    .flat()
    .map((tile) => tile.blockId);
}

function visibleCount(levelJson, occlusionMap) {
  return getLevelTileIds(levelJson).filter(
    (blockId) => (occlusionMap[blockId] ?? []).length === 0,
  ).length;
}

function compareOcclusion(levelJson, generated, truth) {
  const generatedPairs = flattenPairs(generated);
  const truthPairs = flattenPairs(truth);
  let matched = 0;
  for (const pair of generatedPairs) {
    if (truthPairs.has(pair)) matched += 1;
  }
  return {
    generatedPairs: generatedPairs.size,
    truthPairs: truthPairs.size,
    matchedPairs: matched,
    extraPairs: generatedPairs.size - matched,
    missingPairs: truthPairs.size - matched,
    generatedVisible: visibleCount(levelJson, generated),
    truthVisible: visibleCount(levelJson, truth),
  };
}

const args = process.argv.slice(2);
if (args.includes("--help") || args.length === 0) {
  printUsage();
  process.exit(0);
}

const outPath = takeOption(args, "--out");
const comparePath = takeOption(args, "--compare");
const footprint = readNumberOption(args, "--footprint");
const maxLayerGap = readNumberOption(args, "--max-gap");
const sampleGrid = readNumberOption(args, "--sample-grid");
const levelPath = args.find((arg) => !arg.startsWith("--"));

if (!levelPath) {
  throw new Error("Missing <level.json> path.");
}

const levelJson = JSON.parse(await readFile(levelPath, "utf8"));
const generated = generateOcclusionFromLevel(levelJson, {
  footprint,
  maxLayerGap,
  sampleGrid,
});

if (outPath) {
  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, `${JSON.stringify(generated, null, 2)}\n`);
}

if (comparePath) {
  const truth = JSON.parse(await readFile(comparePath, "utf8"));
  console.log(JSON.stringify(compareOcclusion(levelJson, generated, truth), null, 2));
} else if (!outPath) {
  console.log(JSON.stringify(generated, null, 2));
} else {
  console.log(
    JSON.stringify(
      {
        outPath,
        coveredTileCount: Object.keys(generated).length,
        visibleCount: visibleCount(levelJson, generated),
      },
      null,
      2,
    ),
  );
}
