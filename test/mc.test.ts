import { describe, expect, it } from "vitest";
import { run, runPathRange } from "../src/core/fold.js";
import { DEFAULT_MC_SEED, forkMonteCarlo, runPaths, type MonteCarloResult } from "../src/core/mc.js";
import { pathSeed, Rng } from "../src/core/random.js";
import {
  bootstrap,
  derived,
  flow,
  model,
  normal,
  pct,
  stochastic,
  studentT,
  uniform,
} from "../src/dsl/model.js";
import {
  DEFAULT_PERCENTILES,
  formatPercentileCsv,
  formatPercentileTable,
  percentile,
  summarizeMonteCarlo,
  type PercentileSummary,
} from "../src/outputs/table.js";
import retirementMc from "../examples/retirement-mc.js";
import retirementMcCautious from "../examples/retirement-mc-cautious.js";
import retirementMcFatTails from "../examples/retirement-mc-fat-tails.js";
import retirementMcBootstrap from "../examples/retirement-mc-bootstrap.js";

const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
const finals = (mc: MonteCarloResult): number[] =>
  mc.timelines.map((h) => h[h.length - 1]!.stocks.fund!);
const finalsOf = (mc: MonteCarloResult): number[] =>
  mc.timelines.map((h) => h[h.length - 1]!.derived.netWorth!);

describe("seeded PRNG", () => {
  it("is reproducible per seed and distinct across seeds", () => {
    const a = new Rng(123);
    const b = new Rng(123);
    const c = new Rng(124);
    const sa = Array.from({ length: 8 }, () => a.normal());
    const sb = Array.from({ length: 8 }, () => b.normal());
    const sc = Array.from({ length: 8 }, () => c.normal());
    expect(sa).toEqual(sb);
    expect(sa).not.toEqual(sc);
  });

  it("uniform is in [0,1) with the right first moments; normal is ~standard", () => {
    const u = new Rng(7);
    const us = Array.from({ length: 20000 }, () => u.uniform());
    for (const x of us) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
    expect(mean(us)).toBeCloseTo(0.5, 2);
    const n = new Rng(7);
    const ns = Array.from({ length: 20000 }, () => n.normal());
    expect(mean(ns)).toBeCloseTo(0, 2);
    const sd = Math.sqrt(mean(ns.map((x) => x * x)));
    expect(sd).toBeCloseTo(1, 2);
  });

  it("path streams never coincide and re-slicing a range never renumbers them", () => {
    const s = 42;
    const v = (p: number) => new Rng(pathSeed(s, p)).uniform();
    expect(v(0)).not.toBe(v(1));
    expect(v(3)).not.toBe(v(4));
    // A path's stream is fixed by (master seed, path index), so slicing the
    // range for a worker pool never renumbers or re-draws any path.
    const m = model({
      horizon: { start: 0, end: 2, unit: "year" },
      constants: { g: stochastic(pct(0, "year"), normal(pct(100, "year"))) },
      stocks: { fund: 1 },
      rules: [flow("fund", (c) => c.stocks.fund * c.perTick("g"), "g")],
    });
    const full = runPaths(m, { paths: 5, seed: s });
    const slice = runPathRange(m, { seed: s, from: 2, to: 4 });
    expect(slice[0]![2]!.stocks.fund).toBe(full.timelines[2]![2]!.stocks.fund);
    expect(slice[1]![2]!.stocks.fund).toBe(full.timelines[3]![2]!.stocks.fund);
  });
});

describe("stochastic() validation", () => {
  it("rejects bad distributions", () => {
    expect(() => normal(pct(-1, "year"))).toThrow(/non-negative/);
    expect(() => normal(0.15 as never)).toThrow(/rate volatility/);
    expect(() => uniform(pct(9, "year"), pct(2, "year"))).toThrow(/low <= high/);
    expect(() => uniform(pct(2, "year"), pct(9, "month"))).toThrow(/same per-unit/);
    expect(() => stochastic(42 as never, normal(pct(15, "year")))).toThrow(/rate base/);
    expect(() =>
      stochastic(pct(7, "year"), { kind: "cauchy", sd: pct(1, "year") } as never),
    ).toThrow(/normal\(\.\.\.\), uniform\(\.\.\.\), studentT\(\.\.\.\) or bootstrap\(\.\.\.\)/);
  });

  it("rejects bad studentT specs", () => {
    expect(() => studentT(pct(15, "year"), 0)).toThrow(/degrees of freedom/);
    expect(() => studentT(pct(15, "year"), -3)).toThrow(/degrees of freedom/);
    expect(() => studentT(pct(15, "year"), NaN)).toThrow(/degrees of freedom/);
    expect(() => studentT(0.15 as never, 4)).toThrow(/rate volatility/);
    expect(() => studentT(pct(-1, "year"), 4)).toThrow(/non-negative/);
    expect(() => studentT(pct(15, "year"), 4)).not.toThrow();
  });

  it("rejects bad bootstrap specs", () => {
    expect(() => bootstrap([0.05], "year")).toThrow(/at least two observations/);
    expect(() => bootstrap([0.05, NaN], "year")).toThrow(/finite/);
    expect(() => bootstrap([0.05, 0.1], "fortnight" as never)).toThrow(/unknown per-unit/);
    expect(() => bootstrap([0.05, 0.1], "year", { block: 3 })).toThrow(/between 1 and the sample count/);
    expect(() => bootstrap([0.05, 0.1], "year", { block: 0 })).toThrow(/between 1 and the sample count/);
    expect(() => bootstrap([0.05, 0.1], "year", { block: 1.5 })).toThrow(/between 1 and the sample count/);
    expect(() => bootstrap([0.05, 0.1, 0.2], "year", { block: 3 })).not.toThrow();
  });
});

describe("deterministic default (stochastic models under a plain run)", () => {
  it("reads a normal constant at its base rate — identical to the plain model", () => {
    const noisey = model({
      horizon: { start: 0, end: 24, unit: "month" },
      constants: { growth: stochastic(pct(7, "year"), normal(pct(40, "year"))) },
      stocks: { fund: 1000 },
      rules: [flow("fund", (c) => c.stocks.fund * c.perTick("growth"), "growth")],
    });
    const plain = model({
      horizon: { start: 0, end: 24, unit: "month" },
      constants: { growth: pct(7, "year") },
      stocks: { fund: 1000 },
      rules: [flow("fund", (c) => c.stocks.fund * c.perTick("growth"), "growth")],
    });
    expect(run(noisey).map((s) => s.stocks.fund)).toEqual(run(plain).map((s) => s.stocks.fund));
  });

  it("reads a uniform constant at the band midpoint", () => {
    const m = model({
      horizon: { start: 0, end: 1, unit: "year" },
      constants: { g: stochastic(pct(0, "year"), uniform(pct(2, "year"), pct(9, "year"))) },
      stocks: { fund: 100 },
      rules: [flow("fund", (c) => c.stocks.fund * c.perTick("g"), "g")],
    });
    expect(run(m)[1]!.stocks.fund).toBeCloseTo(105.5, 10);
  });
});

describe("runPaths", () => {
  const model0 = model({
    horizon: { start: 0, end: 40, unit: "year" },
    constants: { growth: stochastic(pct(6, "year"), normal(pct(18, "year"))) },
    stocks: { fund: 1000 },
    rules: [flow("fund", (c) => c.stocks.fund * c.perTick("growth"), "growth")],
  });

  it("same seed reproduces every path; a different seed does not", () => {
    const a = runPaths(model0, { paths: 12, seed: 5 });
    const b = runPaths(model0, { paths: 12, seed: 5 });
    const c = runPaths(model0, { paths: 12, seed: 6 });
    expect(JSON.stringify(a.timelines)).toBe(JSON.stringify(b.timelines));
    expect(finals(a)).not.toEqual(finals(c));
    expect(a.seed).toBe(5);
    expect(b.seed).toBe(5);
    expect(runPaths(model0, { paths: 3 }).seed).toBe(DEFAULT_MC_SEED);
  });

  it("a deterministic model collapses to one value at every percentile", () => {
    const plain = model({
      horizon: { start: 0, end: 6, unit: "month" },
      constants: { growth: pct(7, "year") },
      stocks: { fund: 100 },
      rules: [flow("fund", (c) => c.stocks.fund * c.perTick("growth"), "growth")],
    });
    const mc = runPaths(plain, { paths: 7, seed: 2 });
    const summary = summarizeMonteCarlo(mc);
    const det = run(plain)[6]!.stocks.fund!;
    for (const l of summary.labels) expect(summary.rows[6]!.stocks.fund![l]!).toBeCloseTo(det, 12);
  });

  it("validates paths and seed", () => {
    expect(() => runPaths(model0, { paths: 0 })).toThrow(/whole number >= 1/);
    expect(() => runPaths(model0, { paths: 1.5 })).toThrow(/whole number >= 1/);
    expect(() => runPaths(model0, { paths: 3, seed: 0.5 })).toThrow(/seed must be an integer/);
  });
});

describe("Monte Carlo statistics (seeded, so tolerances are stable)", () => {
  it("normal noise is mean-preserving: the path mean matches the expected-value run", () => {
    const m = model({
      horizon: { start: 0, end: 10, unit: "year" },
      constants: { growth: stochastic(pct(0, "year"), normal(pct(20, "year"))) },
      stocks: { fund: 1000 },
      rules: [flow("fund", (c) => c.stocks.fund * c.perTick("growth"), "growth")],
    });
    const mc = runPaths(m, { paths: 5000, seed: 42 });
    const expected = run(m)[10]!.stocks.fund!; // = 1000 exactly: mean-preserving
    expect(expected).toBe(1000);
    expect(Math.abs(mean(finals(mc)) - 1000)).toBeLessThan(40);
    const s = summarizeMonteCarlo(mc, [10, 25, 50, 75, 90]).rows[10]!.stocks.fund!;
    expect(s.p10).toBeLessThan(s.p25);
    expect(s.p25).toBeLessThan(s.p50);
    expect(s.p50).toBeLessThan(s.p75);
    expect(s.p75).toBeLessThan(s.p90);
    // multiplicative noise compounds log-normally: the median sits below the mean
    expect(s.p50).toBeLessThan(mean(finals(mc)));
  });

  it("volatility is tick-unit invariant (sqrt-time scaling, not linear)", () => {
    const maker = (unit: "year" | "month", ticks: number) =>
      model({
        horizon: { start: 0, end: ticks, unit },
        constants: { growth: stochastic(pct(0, "year"), normal(pct(20, "year"))) },
        stocks: { fund: 1000 },
        rules: [flow("fund", (c) => c.stocks.fund * c.perTick("growth"), "growth")],
      });
    // E[s_T^2] / E[s_T]^2 = (1 + sigma^2)^years for per-tick mean-zero shocks —
    // 1.4802 over 10 years whether folded yearly (10 ticks) or monthly (120).
    // Linear sd scaling would give the monthly grid 1.0407 — far outside this
    // band. (Estimator noise is ~6% at 5000 paths; 12% is a safe frame.)
    const rel2 = (f: readonly number[]): number => mean(f.map((x) => x * x)) / mean(f) ** 2;
    const yearly = rel2(finals(runPaths(maker("year", 10), { paths: 5000, seed: 9 })));
    const monthly = rel2(finals(runPaths(maker("month", 120), { paths: 5000, seed: 9 })));
    expect(Math.abs(yearly - 1.4802) / 1.4802).toBeLessThan(0.12);
    expect(Math.abs(monthly - 1.4802) / 1.4802).toBeLessThan(0.12);
    // The two grids must also agree with *each other* — this is the tick-unit
    // invariance itself: linear sd scaling would put them 30% apart.
    expect(Math.abs(monthly - yearly) / yearly).toBeLessThan(0.12);
  });

  it("uniform noise is tick-unit invariant (sqrt-time width scaling)", () => {
    const maker = (unit: "year" | "month", ticks: number) =>
      model({
        horizon: { start: 0, end: ticks, unit },
        constants: {
          g: stochastic(pct(0, "year"), uniform(pct(-10, "year"), pct(10, "year"))),
        },
        stocks: { fund: 1 },
        rules: [flow("fund", (c) => c.stocks.fund * c.perTick("g"), "g")],
      });
    const rel2 = (f: readonly number[]): number => mean(f.map((x) => x * x)) / mean(f) ** 2;
    const yearly = rel2(finals(runPaths(maker("year", 10), { paths: 10000, seed: 21 })));
    const monthly = rel2(finals(runPaths(maker("month", 120), { paths: 10000, seed: 21 })));
    // U[−0.1, 0.1] per year: E[(1+r)^2] = 1 + 0.01/3 per year, ^10 ≈ 1.0339.
    // Linear per-tick bounds would leave the monthly grid near 1.003.
    expect(Math.abs(yearly - 1.0339) / 1.0339).toBeLessThan(0.12);
    expect(Math.abs(monthly - yearly) / yearly).toBeLessThan(0.12);
  });

  it("uniform noise stays in its band and is mean-preserving", () => {
    const m = model({
      horizon: { start: 0, end: 100, unit: "year" },
      constants: { g: stochastic(pct(0, "year"), uniform(pct(-10, "year"), pct(10, "year"))) },
      stocks: { fund: 1 },
      rules: [flow("fund", (c) => c.stocks.fund * c.perTick("g"), "g")],
    });
    const mc = runPaths(m, { paths: 5000, seed: 12 });
    expect(Math.abs(mean(finals(mc)) - 1)).toBeLessThan(0.12); // E = prod E[1+r] = 1
    const lo = (0.9 as number) ** 100;
    const hi = (1.1 as number) ** 100;
    for (const f of finals(mc)) {
      expect(f).toBeGreaterThanOrEqual(lo);
      expect(f).toBeLessThanOrEqual(hi);
    }
    const p50 = summarizeMonteCarlo(mc).rows[100]!.stocks.fund!.p50!;
    expect(p50).toBeGreaterThan(0.75);
    expect(p50).toBeLessThan(0.95); // ~e^(100·E[ln(1+u)]) ≈ 0.843
  });
});

describe("studentT distribution", () => {
  // Per-tick draws read straight off the t=1 delta of a fund of 1.
  const singleTickDraws = (dist: ReturnType<typeof studentT>, paths: number, seed: number): number[] => {
    const m = model({
      horizon: { start: 0, end: 1, unit: "year" },
      constants: { g: stochastic(pct(0, "year"), dist) },
      stocks: { fund: 1 },
      rules: [flow("fund", (c) => c.perTick("g"), "g")],
    });
    return runPaths(m, { paths, seed }).timelines.map(
      (h) => h[1]!.deltas.find((d) => d.stock === "fund")!.amount,
    );
  };

  it("Rng.studentT is centred, has variance df/(df-2), and fat tails", () => {
    const r = new Rng(101);
    const df = 5;
    const xs = Array.from({ length: 40000 }, () => r.studentT(df));
    expect(Math.abs(mean(xs))).toBeLessThan(0.03);
    const sd = Math.sqrt(mean(xs.map((x) => x * x)));
    expect(sd).toBeGreaterThan(1.15);
    expect(sd).toBeLessThan(1.45); // theoretical sqrt(5/3) ≈ 1.291
    // Standard normal p10 is -1.282; t5 sits noticeably lower.
    const p10 = percentile([...xs].sort((a, b) => a - b), 10);
    expect(p10).toBeLessThan(-1.35);
    expect(p10).toBeGreaterThan(-1.65); // theoretical ≈ -1.476
    expect(() => new Rng(1).studentT(0)).toThrow(/degrees of freedom/);
  });

  it("the stated volatility is the true standard deviation for df > 2", () => {
    const draws = singleTickDraws(studentT(pct(20, "year"), 6), 50000, 77);
    expect(Math.abs(mean(draws))).toBeLessThan(0.01); // centred on the base
    const sd = Math.sqrt(mean(draws.map((x) => x * x)));
    expect(Math.abs(sd - 0.2) / 0.2).toBeLessThan(0.05); // standardized, not scaled
  });

  it("at equal stated volatility it puts more mass in the far tails than normal", () => {
    const tDraws = singleTickDraws(studentT(pct(20, "year"), 6), 50000, 5);
    const n = new Rng(5);
    const nDraws = Array.from({ length: 50000 }, () => 0.2 * n.normal());
    const asc = (xs: readonly number[]): number[] => [...xs].sort((a, b) => a - b);
    // Leptokurtic means p10/p90 sit *closer in* at equal sd; the fatness shows
    // beyond ~2 sigma: standardized t6 has p1 = -2.57 sd vs the normal -2.33.
    expect(percentile(asc(tDraws), 1)).toBeLessThan(percentile(asc(nDraws), 1));
    expect(percentile(asc(tDraws), 99)).toBeGreaterThan(percentile(asc(nDraws), 99));
    // …and as a count: well beyond 2.5 sigma, t6 draws should outnumber normals.
    const beyond = (xs: readonly number[]): number =>
      xs.reduce((a, x) => a + (Math.abs(x) > 0.5 ? 1 : 0), 0);
    // t6 draws beyond 2.5 sd outnumber normal ~1.9:1 in theory (1.9% vs 1.24%).
    expect(beyond(tDraws)).toBeGreaterThan(1.4 * beyond(nDraws));
  });

  it("is tick-unit invariant, like normal (sqrt-time scaling of the true sd)", () => {
    const maker = (unit: "year" | "month", ticks: number) =>
      model({
        horizon: { start: 0, end: ticks, unit },
        constants: { growth: stochastic(pct(0, "year"), studentT(pct(20, "year"), 6)) },
        stocks: { fund: 1000 },
        rules: [flow("fund", (c) => c.stocks.fund * c.perTick("growth"), "growth")],
      });
    const rel2 = (f: readonly number[]): number => mean(f.map((x) => x * x)) / mean(f) ** 2;
    // Same target as the normal mean-0/sd-20% test — the standardization makes
    // the compounded second moment depend only on the true sd: 1.04^10.
    const yearly = rel2(finals(runPaths(maker("year", 10), { paths: 5000, seed: 9 })));
    const monthly = rel2(finals(runPaths(maker("month", 120), { paths: 5000, seed: 9 })));
    expect(Math.abs(yearly - 1.4802) / 1.4802).toBeLessThan(0.12);
    expect(Math.abs(monthly - yearly) / yearly).toBeLessThan(0.12);
  });

  it("reads the base rate in a deterministic run", () => {
    const noisey = model({
      horizon: { start: 0, end: 24, unit: "month" },
      constants: {
        growth: stochastic(pct(7, "year"), studentT(pct(40, "year"), 4)),
        hist: stochastic(pct(7, "year"), bootstrap([0.02, 0.11, -0.37, 0.19, -0.05], "year")),
      },
      stocks: { fund: 1000 },
      rules: [flow("fund", (c) => c.stocks.fund * c.perTick("growth"), "growth")],
    });
    const plain = model({
      horizon: { start: 0, end: 24, unit: "month" },
      constants: { growth: pct(7, "year"), hist: pct(7, "year") },
      stocks: { fund: 1000 },
      rules: [flow("fund", (c) => c.stocks.fund * c.perTick("growth"), "growth")],
    });
    expect(run(noisey).map((s) => s.stocks.fund)).toEqual(run(plain).map((s) => s.stocks.fund));
  });
});

describe("bootstrap distribution", () => {
  const SAMPLES = [0.01, 0.2, -0.3, 0.09, -0.04]; // mean -0.008
  const deviations = (x: number): number => x - mean(SAMPLES);

  it("draws replay the historical deviations around the base rate", () => {
    const m = model({
      horizon: { start: 0, end: 1, unit: "year" },
      constants: { g: stochastic(pct(5, "year"), bootstrap(SAMPLES, "year")) },
      stocks: { fund: 1 },
      rules: [flow("fund", (c) => c.perTick("g"), "g")],
    });
    const draws = runPaths(m, { paths: 2000, seed: 31 }).timelines.map(
      (h) => h[1]!.deltas.find((d) => d.stock === "fund")!.amount,
    );
    const possible = SAMPLES.map((x) => 0.05 + deviations(x));
    const counts = new Map<string, number>();
    for (const d of draws) counts.set(d.toFixed(12), (counts.get(d.toFixed(12)) ?? 0) + 1);
    // Every historical value appears, nothing else does, and the empirical
    // shape is the uniform resampling of five points: ~400 each at 2000
    // paths, well inside a 3-sigma multinomial band (±54).
    expect(counts.size).toBe(5);
    for (const p of possible) expect(counts.has(p.toFixed(12))).toBe(true);
    for (const c of counts.values()) {
      expect(c).toBeGreaterThan(340);
      expect(c).toBeLessThan(460);
    }
  });

  it("block > 1 serves consecutive cyclic runs of the history", () => {
    const m = model({
      horizon: { start: 0, end: 8, unit: "year" },
      constants: {
        g: stochastic(pct(5, "year"), bootstrap([0.01, 0.02, 0.03, 0.04], "year", { block: 4 })),
      },
      stocks: { obs: 0 },
      rules: [flow("obs", (c) => c.perTick("g"), "g")],
    });
    // drawTick fires once per snapshot (t=0..8); the t=0 draw takes a slot too.
    const draws = runPaths(m, { paths: 60, seed: 77 }).timelines.map((h) =>
      h.slice(1).map((s) => s.deltas.find((d) => d.stock === "obs")!.amount),
    );
    const devSet = [0.01, 0.02, 0.03, 0.04].map((x) => 0.05 + (x - 0.025));
    for (const path of draws) {
      // Draws 4..7 (the second full block) must be one cyclic run of the four
      // observations: consecutive steps advance by +0.01, except the wrap.
      const block = path.slice(3, 7);
      expect([...block].sort((a, b) => a - b).map((x) => x.toFixed(12))).toEqual(
        [...devSet].sort((a, b) => a - b).map((x) => x.toFixed(12)),
      );
      for (let i = 0; i < 3; i++) {
        const step = block[i + 1]! - block[i]!;
        expect(Math.abs(step - 0.01) < 1e-12 || Math.abs(step + 0.03) < 1e-12).toBe(true);
      }
    }
  });

  it("is tick-unit invariant (sqrt-time scaling of the historical spread)", () => {
    // Two observations, ±0.1 around their mean: per-year variance 0.01.
    const maker = (unit: "year" | "month", ticks: number) =>
      model({
        horizon: { start: 0, end: ticks, unit },
        constants: { g: stochastic(pct(0, "year"), bootstrap([0.1, 0.3], "year")) },
        stocks: { fund: 1 },
        rules: [flow("fund", (c) => c.stocks.fund * c.perTick("g"), "g")],
      });
    const rel2 = (f: readonly number[]): number => mean(f.map((x) => x * x)) / mean(f) ** 2;
    // E[(1+r)^2] per year = 1 + 0.01 → 1.01^10 ≈ 1.1046 on any grid.
    const yearly = rel2(finals(runPaths(maker("year", 10), { paths: 10000, seed: 21 })));
    const monthly = rel2(finals(runPaths(maker("month", 120), { paths: 10000, seed: 21 })));
    expect(Math.abs(yearly - 1.1046) / 1.1046).toBeLessThan(0.12);
    expect(Math.abs(monthly - yearly) / yearly).toBeLessThan(0.12);
  });

  it("same-world forks replay bootstrap block queues exactly", () => {
    const m = model({
      horizon: { start: 0, end: 10, unit: "year" },
      constants: {
        g: stochastic(pct(5, "year"), bootstrap([0.02, 0.12, -0.28, 0.07], "year", { block: 2 })),
      },
      stocks: { fund: 100 },
      rules: [flow("fund", (c) => c.stocks.fund * c.perTick("g"), "g")],
    });
    const mc = runPaths(m, { paths: 8, seed: 3 });
    const branch = forkMonteCarlo(mc, 6, m, {});
    for (let p = 0; p < 8; p++) {
      expect(branch.timelines[p]![10]!.stocks.fund).toBe(mc.timelines[p]![10]!.stocks.fund);
    }
  });
});

describe("forkMonteCarlo (same-world what-ifs)", () => {
  const trunk = model({
    horizon: { start: 0, end: 10, unit: "year" },
    constants: { growth: stochastic(pct(6, "year"), normal(pct(18, "year"))) },
    stocks: { fund: 1000 },
    rules: [flow("fund", (c) => c.stocks.fund * c.perTick("growth"), "growth")],
  });

  it("an unchanged variant replays the trunk pathwise — the prefix is shared by reference", () => {
    const mc = runPaths(trunk, { paths: 16, seed: 3 });
    const branch = forkMonteCarlo(mc, 5, trunk, {});
    expect(branch.paths).toBe(16);
    expect(branch.seed).toBe(3); // inherits the trunk seed by default
    for (let p = 0; p < 16; p++) {
      expect(branch.timelines[p]![10]!.stocks.fund).toBe(mc.timelines[p]![10]!.stocks.fund);
      expect(branch.timelines[p]![3]).toBe(mc.timelines[p]![3]); // shared snapshot objects
    }
  });

  it("rejects a different seed: a branch must continue the trunk's world", () => {
    const mc = runPaths(trunk, { paths: 4, seed: 3 });
    expect(() => forkMonteCarlo(mc, 5, trunk, { seed: 4 })).toThrow(/continues the trunk's world/);
    expect(() => forkMonteCarlo(mc, 5, trunk, { seed: 3 })).not.toThrow();
  });

  it("rejects a re-ticked branch instead of silently mixing worlds", () => {
    const mc = runPaths(trunk, { paths: 4, seed: 3 });
    expect(() =>
      forkMonteCarlo(mc, 5, trunk, { horizon: { start: 0, end: 120, unit: "month" } }),
    ).toThrow(/keep the trunk's tick grid/);
    expect(() =>
      forkMonteCarlo(mc, 5, trunk, {
        horizon: { start: 0, end: 10, unit: "year", convention: "actual/365" },
      }),
    ).toThrow(/keep the trunk's tick grid/);
  });

  it("a changed variant shares the prefix but diverges after the fork", () => {
    const mc = runPaths(trunk, { paths: 8, seed: 3 });
    const variant = model({
      horizon: { start: 0, end: 10, unit: "year" },
      constants: { growth: stochastic(pct(6, "year"), normal(pct(18, "year"))) },
      stocks: { fund: 0 },
      rules: [
        flow("fund", (c) => c.stocks.fund * c.perTick("growth"), "growth"),
        flow("fund", 50, "extra"),
      ],
    });
    const branch = forkMonteCarlo(mc, 4, variant, {});
    expect(branch.timelines[0]![4]).toBe(mc.timelines[0]![4]);
    const diffs = branch.timelines.map(
      (h, p) => h[10]!.stocks.fund! - mc.timelines[p]![10]!.stocks.fund!,
    );
    for (const d of diffs) expect(d).toBeGreaterThan(0); // +50/yr for 6 years, always
  });
});

describe("percentile summarization", () => {
  it("percentile() interpolates between closest ranks (R-7)", () => {
    const xs = [1, 2, 3, 4];
    expect(percentile(xs, 0)).toBe(1);
    expect(percentile(xs, 50)).toBeCloseTo(2.5, 10);
    expect(percentile(xs, 25)).toBeCloseTo(1.75, 10);
    expect(percentile(xs, 100)).toBe(4);
    expect(percentile([7], 37)).toBe(7);
  });

  it("summarizeMonteCarlo defaults to p10/p50/p90 and counts paths", () => {
    const m = model({
      horizon: { start: 0, end: 3, unit: "year" },
      constants: { g: stochastic(pct(5, "year"), normal(pct(30, "year"))) },
      stocks: { fund: 100 },
      rules: [flow("fund", (c) => c.stocks.fund * c.perTick("g"), "g")],
      derived: [],
    });
    const mc = runPaths(m, { paths: 60, seed: 8 });
    const summary = summarizeMonteCarlo(mc);
    expect(summary.percentiles).toEqual(DEFAULT_PERCENTILES);
    expect(summary.labels).toEqual(["p10", "p50", "p90"]);
    expect(summary.rows).toHaveLength(4);
    expect(summary.rows[0]!.count).toBe(60);
    expect(summary.rows[0]!.stocks.fund!.p10).toBe(100);
    expect(summary.rows[0]!.stocks.fund!.p90).toBe(100);
  });

  it("carries the calendar basis through to the rows", () => {
    const m = model({
      horizon: { start: 0, end: 2, unit: "month", convention: "actual/365", basis: Date.UTC(2026, 0, 1) },
      constants: { g: stochastic(pct(6, "year"), normal(pct(20, "year"))) },
      stocks: { fund: 1 },
      rules: [flow("fund", (c) => c.stocks.fund * c.perTick("g"), "g")],
    });
    const summary = summarizeMonteCarlo(runPaths(m, { paths: 5, seed: 1 }));
    expect(summary.rows[1]!.basis).toBe(Date.UTC(2026, 0, 1));
    const table = formatPercentileTable(summary);
    expect(table).toContain("date");
    expect(table).toContain("2026-02-01");
  });

  it("rejects mismatched path grids and bad percentile specs", () => {
    const m = model({
      horizon: { start: 0, end: 2, unit: "year" },
      constants: { g: stochastic(pct(5, "year"), normal(pct(30, "year"))) },
      stocks: { fund: 1 },
      rules: [flow("fund", (c) => c.stocks.fund * c.perTick("g"), "g")],
    });
    const mc = runPaths(m, { paths: 2, seed: 1 }) as MonteCarloResult;
    const broken = { ...mc, timelines: [mc.timelines[0]!, mc.timelines[0]!.slice(0, 2)] };
    expect(() => summarizeMonteCarlo(broken)).toThrow(/share the tick grid/);
    expect(() => summarizeMonteCarlo(mc, [])).toThrow(/at least one percentile/);
    expect(() => summarizeMonteCarlo(mc, [101])).toThrow(/within 0\.\.100/);
  });

  it("renders aligned tables and CSV with one column per stock × percentile", () => {
    const table = formatPercentileTable(makeSummary());
    const header = table.split("\n")[0]!;
    expect(header).toContain("fund·p10");
    expect(header).toContain("fund·p50");
    expect(header).toContain("~w·p50");
    const csv = formatPercentileCsv(makeSummary());
    const [line0, lineT0, lineT1] = csv.split("\n");
    expect(line0).toBe("t,fund·p10,fund·p50,~w·p10,~w·p50");
    // t=0 collapses every percentile to the initial state…
    expect(lineT0!.split(",")).toEqual(["0", "100", "100", "200", "200"]);
    // …and at t=1 the band is open, raw numbers, w exactly 2·fund.
    const cells = lineT1!.split(",");
    expect(cells).toHaveLength(5);
    expect(lineT1).not.toContain('"');
    expect(Number(cells[1])).toBeLessThan(Number(cells[2])); // p10 < p50
    expect(Number(cells[3])).toBeCloseTo(2 * Number(cells[1]), 6);
  });

  it("exposes percentiles in a table next to the fold semantics (netWorth = sum)", () => {
    const summary = makeSummary();
    const row = summary.rows[1]!;
    expect(row.stocks.fund!.p50).toBeGreaterThan(row.stocks.fund!.p10!);
  });
});

function makeSummary(): PercentileSummary {
  const m = model({
    horizon: { start: 0, end: 1, unit: "year" },
    constants: { g: stochastic(pct(5, "year"), normal(pct(30, "year"))) },
    stocks: { fund: 100 },
    rules: [flow("fund", (c) => c.stocks.fund * c.perTick("g"), "g")],
    derived: [derived("w", (c) => 2 * c.stocks.fund)],
  });
  return summarizeMonteCarlo(runPaths(m, { paths: 40, seed: 3 }), [10, 50]);
}

describe("retirement Monte Carlo exemplar", () => {
  it("the deterministic run matches a hand-rolled expected-value loop", () => {
    const history = run(retirementMc);
    let preTax = 120000;
    let cash = 25000;
    const i = 0.07 / 12;
    const j = 0.015 / 12;
    for (let t = 1; t <= 240; t++) {
      preTax = (preTax + 2750) * (1 + i);
      cash = cash * (1 + j);
      // 240 folded multiplications: normalizeRate's (364/12)/364 chain and the
      // hand-rolled /12 diverge at the float-noise level, so 6 digits not 8.
      expect(history[t]!.stocks.preTax).toBeCloseTo(preTax, 6);
      expect(history[t]!.stocks.cash).toBeCloseTo(cash, 6);
    }
  });

  it("percentile bands widen with the horizon and the mean tracks the expected value", () => {
    const mc = runPaths(retirementMc, { paths: 1000, seed: 11 });
    const summary = summarizeMonteCarlo(mc, [10, 50, 90]);
    const det = run(retirementMc);
    const width = (t: number): number =>
      summary.rows[t]!.derived.netWorth!.p90! - summary.rows[t]!.derived.netWorth!.p10!;
    expect(width(240)).toBeGreaterThan(width(12) * 3); // vol accrues roughly sqrt-time
    const pathMean = mean(mc.timelines.map((h) => h[240]!.derived.netWorth!));
    // mean-preserving noise: E[netWorth] equals the expected-value fold
    expect(Math.abs(pathMean - det[240]!.derived.netWorth!) / det[240]!.derived.netWorth!).toBeLessThan(0.05);
  });

  it("same-world de-risking compresses the distribution: lifts the floor, caps the upside", () => {
    const mc = runPaths(retirementMc, { paths: 1000, seed: 13 });
    const branch = forkMonteCarlo(mc, 120, retirementMcCautious, {});
    const cols = [0, 10, 50, 90, 100];
    const trunkS = summarizeMonteCarlo(mc, cols).rows[240]!.derived.netWorth!;
    const branchS = summarizeMonteCarlo(branch, cols).rows[240]!.derived.netWorth!;
    // Every path faces its trunk path's exact shocks (same-world fork), so the
    // whole band shift is the sweep's: cash at 1.5% floors the worst outcome,
    // trims the median, and caps the best one.
    expect(branchS.p0).toBeGreaterThan(trunkS.p0);
    expect(branchS.p100).toBeLessThan(trunkS.p100);
    expect(branchS.p50).toBeLessThan(trunkS.p50); // risk, not free
    const width = (s: Record<string, number>) => s.p90! - s.p10!;
    expect(width(branchS)).toBeLessThan(width(trunkS) / 2);
  });
});

describe("fat-tail and bootstrap exemplars (studentT / bootstrap)", () => {
  it("both deterministic folds equal the normal-returns expected-value path", () => {
    const det = run(retirementMc).map((s) => s.derived.netWorth);
    expect(run(retirementMcFatTails).map((s) => s.derived.netWorth)).toEqual(det);
    expect(run(retirementMcBootstrap).map((s) => s.derived.netWorth)).toEqual(det);
  });

  // The monthly growth rate of a path: the "growth" delta divided by the
  // balance it compounded — the start-of-tick preTax plus this tick's
  // contribution, which fires first (rules apply cumulatively within a tick).
  const monthlyRates = (mc: MonteCarloResult): number[] =>
    mc.timelines.flatMap((h) =>
      h.slice(1).map((s, i) => {
        const d = s.deltas.find((x) => x.rule.startsWith("growth"))!;
        const contrib = s.deltas.find((x) => x.rule === "monthly contribution")!.amount;
        return d.amount / (h[i]!.stocks.preTax! + contrib);
      }),
    );

  it("Student-t growth puts ~2x the monthly shocks beyond 2.5σ, at equal vol", () => {
    const nRates = monthlyRates(runPaths(retirementMc, { paths: 500, seed: 17 }));
    const tRates = monthlyRates(runPaths(retirementMcFatTails, { paths: 500, seed: 17 }));
    const sd = (xs: readonly number[]): number => {
      const m = mean(xs);
      return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
    };
    // Hoist the moments: recomputing mean/sd per element would be O(n²) at
    // 120k shocks.
    const beyond = (xs: readonly number[], k: number): number => {
      const m = mean(xs);
      const s = sd(xs);
      return xs.reduce((a, x) => a + (Math.abs(x - m) > k * s ? 1 : 0), 0);
    };
    // Same stated 15%/yr vol ⇒ same monthly σ; t6 theory: 1.9% vs 1.24% of
    // draws beyond 2.5σ. Compounded wealth percentiles wash this out (240
    // shocks per path → CLT), but the shock stream itself stays fat-tailed.
    expect(sd(tRates)).toBeCloseTo(sd(nRates), 2);
    expect(beyond(tRates, 2.5)).toBeGreaterThan(1.4 * beyond(nRates, 2.5));
    expect(beyond(tRates, 3)).toBeGreaterThan(beyond(nRates, 3));
  });

  it("bootstrap growth replays exactly the 12 historical deviations, reproducibly", () => {
    const mc = runPaths(retirementMcBootstrap, { paths: 300, seed: 23 });
    const again = runPaths(retirementMcBootstrap, { paths: 300, seed: 23 });
    expect(finalsOf(mc)).toEqual(finalsOf(again));
    // Every draw is the monthly base plus one of twelve sqrt-scaled sample
    // deviations — so the shock stream takes exactly twelve distinct values.
    const rates = new Set(monthlyRates(mc).map((r) => r.toFixed(12)));
    expect(rates.size).toBe(12);
  });
});
