import { bootstrap, derived, flow, model, pct, stochastic, studentT } from "kairotron";

// Fat-tailed Monte Carlo version of the retirement exemplar: the same monthly
// fold, but growth is Student-t (df = 6) with the same 7%/year expectation and
// 15%/year true standard deviation as retirement-mc.ts — crashes are ordinary
// draws, not 5σ curiosities. The deterministic cousin of this file uses
// bootstrap() on a historical annual series (blocks of 3, so bad years follow
// bad ones); both noises are centered on the base, so a deterministic run
// (no seed) is exactly the expected-value path — the same numbers as
// retirement-mc.ts.
//
//   npx tsx src/cli.ts examples/retirement-mc-fat-tails.ts --mc 500 --seed 1 --percentiles 1,50,99
export default model({
  horizon: { start: 0, end: 240, unit: "month" },
  constants: {
    contribution: 2750,
    growth: stochastic(pct(7, "year"), studentT(pct(15, "year"), 6)),
    cashYield: pct(1.5, "year"),
  },
  stocks: {
    preTax: 120000,
    cash: 25000,
  },
  rules: [
    flow("preTax", (c) => c.constants.contribution, "monthly contribution"),
    flow("preTax", (c) => c.stocks.preTax * c.perTick("growth"), "growth @ 7%/year (Student-t)"),
    flow("cash", (c) => c.stocks.cash * c.perTick("cashYield"), "interest @ 1.5%/year"),
  ],
  derived: [derived("netWorth", (c) => c.stocks.preTax + c.stocks.cash)],
});
