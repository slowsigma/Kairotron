import { bootstrap, derived, flow, model, pct, stochastic } from "kairotron";

// Historical-bootstrap Monte Carlo version of the retirement exemplar: the
// same monthly fold, but growth resamples an observed annual return series
// instead of drawing from a parametric shape. Each month gets one year's
// deviation from the series mean, sqrt-time-scaled onto the tick — so the
// base rate stays the expectation and the *shape* (skew, fat tails, the
// -0.37 crash year) comes from history. block: 3 draws runs of three
// consecutive observations (wrapped), so bad years keep following bad years.
// A deterministic run (no seed) is exactly the expected-value path.
//
//   npx tsx src/cli.ts examples/retirement-mc-bootstrap.ts --mc 500 --seed 1
export default model({
  horizon: { start: 0, end: 240, unit: "month" },
  constants: {
    contribution: 2750,
    growth: stochastic(
      pct(7, "year"),
      bootstrap(
        [0.21, -0.05, 0.13, 0.09, -0.37, 0.26, 0.05, 0.16, -0.11, 0.31, -0.04, 0.12],
        "year",
        { block: 3 },
      ),
    ),
    cashYield: pct(1.5, "year"),
  },
  stocks: {
    preTax: 120000,
    cash: 25000,
  },
  rules: [
    flow("preTax", (c) => c.constants.contribution, "monthly contribution"),
    flow("preTax", (c) => c.stocks.preTax * c.perTick("growth"), "growth @ 7%/year (bootstrap)"),
    flow("cash", (c) => c.stocks.cash * c.perTick("cashYield"), "interest @ 1.5%/year"),
  ],
  derived: [derived("netWorth", (c) => c.stocks.preTax + c.stocks.cash)],
});
