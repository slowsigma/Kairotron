#!/usr/bin/env node
import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fork, run } from "./core/fold.js";
import { forkMonteCarlo, runPaths } from "./core/mc.js";
import { DAY_COUNTS, isDayCount, isTickUnit, retickHorizon } from "./core/units.js";
import type { Branch, DayCount, Horizon, Model, TickUnit } from "./core/types.js";
import {
  formatCsv,
  formatDiff,
  formatFlows,
  formatPercentileCsv,
  formatPercentileTable,
  formatTable,
  summarizeMonteCarlo,
} from "./outputs/table.js";

function usage(code: number): never {
  console.error(
    [
      "usage: kairotron <model.ts> [options]",
      "",
      "options:",
      "  --csv            print CSV instead of the table",
      "  --flows          also print per-tick deltas with rule provenance",
      "  --unit <unit>    re-tick the horizon to a new unit (duration-preserving,",
      "                   rates re-normalized; --end overrides the converted end)",
      "  --convention <c> day-count convention for unit conversions",
      `                   (${DAY_COUNTS.join(", ")}; default abstract)`,
      "  --end <n>        override the horizon end tick",
      "  --fork-at <t>    fork a what-if branch at tick t (from <variant>)",
      "  --variant <file> model file the branch continues with",
      "  --diff           also print the branch's per-tick delta vs the trunk",
      "  --mc <paths>     Monte Carlo: fold <paths> stochastic paths and",
      "                   print the percentile table instead of a single run",
      "  --seed <n>       Monte Carlo seed (default 1; same seed, same paths)",
      "  --percentiles <p> Monte Carlo percentiles, comma-separated",
      "                   (default 10,50,90)",
      "",
      `units: second, minute, hour, day, week, month, quarter, year`,
    ].join("\n"),
  );
  process.exit(code);
}

const args = process.argv.slice(2);
let csv = false;
let flows = false;
let diff = false;
let unitOverride: TickUnit | undefined;
let conventionOverride: DayCount | undefined;
let end: number | undefined;
let forkAt: number | undefined;
let variantFile: string | undefined;
let mcPaths: number | undefined;
let mcSeed: number | undefined;
let percentiles: number[] | undefined;
const positional: string[] = [];

for (let i = 0; i < args.length; i++) {
  const arg = args[i]!;
  if (arg === "--csv") csv = true;
  else if (arg === "--flows") flows = true;
  else if (arg === "--diff") diff = true;
  else if (arg === "--unit") {
    const value = args[++i];
    if (!value) usage(1);
    if (!isTickUnit(value)) {
      console.error(`unknown tick unit: ${value}`);
      usage(1);
    }
    unitOverride = value;
  } else if (arg === "--convention") {
    const value = args[++i];
    if (!value || !isDayCount(value)) {
      console.error(`unknown day-count convention: ${value ?? "(missing)"} (expected ${DAY_COUNTS.join(", ")})`);
      usage(1);
    }
    conventionOverride = value;
  } else if (arg === "--end") {
    const raw = args[++i];
    end = raw === undefined ? Number.NaN : Number(raw);
    if (!Number.isInteger(end)) usage(1);
  } else if (arg === "--fork-at") {
    const raw = args[++i];
    forkAt = raw === undefined ? Number.NaN : Number(raw);
    if (!Number.isInteger(forkAt)) usage(1);
  } else if (arg === "--variant") {
    variantFile = args[++i];
    if (!variantFile) usage(1);
  } else if (arg === "--mc") {
    const raw = args[++i];
    mcPaths = raw === undefined ? Number.NaN : Number(raw);
    if (!Number.isInteger(mcPaths) || mcPaths < 1) {
      console.error("--mc requires a whole number of paths >= 1");
      usage(1);
    }
  } else if (arg === "--seed") {
    const raw = args[++i];
    mcSeed = raw === undefined ? Number.NaN : Number(raw);
    if (!Number.isInteger(mcSeed)) {
      console.error("--seed requires an integer");
      usage(1);
    }
  } else if (arg === "--percentiles") {
    const raw = args[++i];
    percentiles = (raw ?? "")
      .split(",")
      .filter((s) => s !== "")
      .map(Number);
    if (
      percentiles.length === 0 ||
      percentiles.some((p) => !Number.isFinite(p) || p < 0 || p > 100)
    ) {
      console.error(`--percentiles expects comma-separated values in 0..100 (got ${raw ?? "(missing)"})`);
      usage(1);
    }
  } else if (arg === "-h" || arg === "--help") usage(0);
  else if (arg.startsWith("-")) {
    console.error(`unknown option: ${arg}`);
    usage(1);
  } else positional.push(arg);
}

const file = positional[0];
if (!file || positional.length > 1) usage(1);
if (forkAt !== undefined && !variantFile) {
  console.error("--fork-at requires --variant (the model the branch continues with)");
  usage(1);
}
if (mcPaths !== undefined && flows) {
  console.error("--flows shows per-tick deltas of a single deterministic run; drop it with --mc");
  usage(1);
}
if (mcPaths !== undefined && diff) {
  console.error("--diff is a single-path comparison; drop it with --mc");
  usage(1);
}

// Load the user's model file. Models are TypeScript imports deep, so the
// loading process needs a TS loader. Under tsx (the dev flow) hooks are
// already active and register() is a no-op to be safe about duplication; the
// compiled bin runs under plain node, so we register tsx's ESM hook first
// (registering after a failed import doesn't work — the failure is cached).
async function importModel(file: string): Promise<{ default?: Model }> {
  const href = pathToFileURL(resolve(file)).href;
  let loaderAvailable = false;
  try {
    const { register } = await import("tsx/esm/api");
    register();
    loaderAvailable = true;
  } catch {
    // tsx is not installed; fall through to a plain import (works for JS models).
  }
  try {
    return await import(href);
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e));
    const code = (err as NodeJS.ErrnoException).code;
    if (!loaderAvailable && (code === "ERR_MODULE_NOT_FOUND" || code === "ERR_UNKNOWN_FILE_EXTENSION")) {
      throw new Error(
        `cannot load '${file}': no TypeScript loader available (install tsx, or run via npx tsx src/cli.ts)`,
        { cause: err },
      );
    }
    throw err;
  }
}

async function loadModel(file: string): Promise<Model> {
  const mod = await importModel(file);
  // tsx compiles a model file in a CommonJS project to exports.default, so
  // Node's ESM interop hands us { default: model } nested one level deeper
  // than a real ESM default export; walk the interop wrappers to find it.
  const unwrap = (value: unknown): Model | undefined => {
    if (!value || typeof value !== "object") return undefined;
    if (Array.isArray((value as Record<string, unknown>).rules)) return value as Model;
    if ("default" in value) return unwrap((value as Record<string, unknown>).default);
    return undefined;
  };
  const model = unwrap(mod.default ?? mod);
  if (!model) {
    console.error(`${file} must default-export a model (built with model({...}) from "kairotron")`);
    process.exit(1);
  }
  return model;
}

function fail(e: unknown): never {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}

function report<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    return fail(e);
  }
}

async function reportAsync<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    return fail(e);
  }
}

const model = await reportAsync(() => loadModel(file));

// Re-ticking preserves the horizon's duration: 0..12 monthly ticks re-express
// as 0..1 yearly tick, and rates re-normalize. --end (in the new unit) opts
// out for the end bound; --convention overrides the model's day count.
let horizon: Horizon | undefined;
if (unitOverride !== undefined || end !== undefined || conventionOverride !== undefined) {
  try {
    horizon = retickHorizon(
      { ...model.horizon, convention: conventionOverride ?? model.horizon.convention },
      unitOverride ?? model.horizon.unit,
    );
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
  if (end !== undefined) horizon = { ...horizon, end };
}

// Monte Carlo mode: fold N seeded paths and print the percentile timeline
// instead of a single history. Deterministic runs are untouched — this mode
// only exists so stochastic constants get sampled.
if (mcPaths !== undefined) {
  const mc = report(() =>
    runPaths(model, {
      paths: mcPaths,
      ...(mcSeed !== undefined ? { seed: mcSeed } : {}),
      ...(horizon !== undefined ? { horizon } : {}),
    }),
  );
  const summary = report(() => summarizeMonteCarlo(mc, percentiles));
  console.log(`monte carlo — ${mc.paths} paths × ${summary.rows.length - 1} ticks · seed ${mc.seed}`);
  console.log(csv ? formatPercentileCsv(summary) : formatPercentileTable(summary));
  if (forkAt !== undefined) {
    const variant = await reportAsync(() => loadModel(variantFile!));
    // Same-world continuation: inherit the already-run trunk's seed.
    const branch = report(() => forkMonteCarlo(mc, forkAt, variant, {}));
    const branchSummary = report(() => summarizeMonteCarlo(branch, percentiles));
    console.log("");
    console.log(
      `branch '${basename(variantFile!)}' — forked at t=${forkAt}; each path continues its trunk path's shocks`,
    );
    console.log(csv ? formatPercentileCsv(branchSummary) : formatPercentileTable(branchSummary));
  }
  process.exit(0);
}

const history = report(() => run(model, horizon));
console.log(csv ? formatCsv(history) : formatTable(history));
if (flows) {
  console.log("");
  console.log(formatFlows(history));
}

// Branches & what-if: the trunk is final; the variant model continues from
// the snapshot at --fork-at, sharing the prefix for free. The variant's own
// horizon sets the branch end, so a what-if can run longer than the trunk.
if (forkAt !== undefined) {
  const variant = await reportAsync(() => loadModel(variantFile!));
  const branch: Branch = report(() =>
    fork(history, forkAt, variant, { label: basename(variantFile!) }),
  );
  console.log("");
  const forkNote =
    branch.forkTBranch === forkAt
      ? `forked at t=${forkAt}`
      : `forked at t=${forkAt} (= t=${branch.forkTBranch} ${branch.horizon.unit})`;
  console.log(`branch '${basename(variantFile!)}' — ${forkNote}`);
  console.log(formatTable(branch.snapshots));
  if (flows) {
    console.log("");
    // The branch's own fork tick, not the trunk's, since a re-ticked branch
    // shares a sparse prefix whose earlier moments are trunk history.
    console.log(formatFlows(branch.snapshots.filter((s) => s.t >= branch.forkTBranch)));
  }
  if (diff) {
    console.log("");
    console.log(`Δ vs trunk (branch − trunk)`);
    console.log(formatDiff(history, branch));
  }
}
