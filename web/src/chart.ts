import { snapAtOrBefore } from "../../src/core/fold.js";
import type { PercentileSummary } from "../../src/outputs/table.js";
import type { Snapshot } from "../../src/core/types.js";

export type ChartMode = "stacked" | "lines";

// X-axis labeler: plain tick numbers by default, calendar labels once the
// timeline carries a basis (plan.md: axis labels depend on the time mode).
export type XLabel = (t: number) => string;

export interface LegendEntry {
  name: string;
  color: string;
  value: number;
}

// The trunk continuation drawn behind an active branch: the path not taken,
// dashed and faint (Strudel's ghost-pattern trick, aimed at what-ifs).
export interface Ghost {
  snapshots: readonly Snapshot[];
  forkT: number;
}

export const PALETTE = [
  "#8ab4ff", "#ffab70", "#7edb9a", "#ff8fb3", "#5bdcd0",
  "#f2cf5b", "#c39bf5", "#ff7a7a", "#89b7c9", "#b8c97e",
];

export const colorOf = (i: number): string => PALETTE[i % PALETTE.length];

const W = 900;
const PL = 58;
const PR = 10;
const PT = 10;
const PB = 20;

export const chartNames = (snap: Snapshot): string[] => Object.keys(snap.stocks);

// Derivations can also be introduced mid-run (a fork variant adding one), so
// the derived pane must union across snapshots like stockNamesOf does — the
// first snapshot is the trunk's S0 for branches and says nothing about what
// the variant computes later.
export function derivedNamesOf(history: readonly Snapshot[]): string[] {
  const names = new Set<string>();
  for (const s of history) for (const k of Object.keys(s.derived)) names.add(k);
  return [...names];
}

// Union across snapshots, first-appearance order: a fork branch carries the
// trunk's stocks in its shared prefix and a variant may add new ones, and
// first-appearance order keeps colors stable across branch switches.
export function stockNamesOf(history: readonly Snapshot[]): string[] {
  const names = new Set<string>();
  for (const s of history) for (const k of Object.keys(s.stocks)) names.add(k);
  return [...names];
}

const fmtNum = (v: number, digits = 2): string =>
  v.toLocaleString("en", { maximumFractionDigits: digits });

const fmtAxis = (v: number): string =>
  Math.abs(v) >= 10000
    ? v.toLocaleString("en", { notation: "compact", maximumSignificantDigits: 3 })
    : fmtNum(v, Math.abs(v) >= 100 ? 0 : 2);

const xFor = (t: number, t0: number, tN: number): number =>
  PL + ((tN === t0 ? 0 : (t - t0) / (tN - t0)) * (W - PL - PR));

export function tickAt(svg: SVGSVGElement, clientX: number, t0: number, tN: number): number {
  const rect = svg.getBoundingClientRect();
  const x = ((clientX - rect.left) / rect.width) * W;
  const frac = Math.min(1, Math.max(0, (x - PL) / (W - PL - PR)));
  return Math.round(t0 + frac * (tN - t0));
}

function grid(
  h: number,
  yOf: (v: number) => number,
  min: number,
  max: number,
  t0: number,
  tN: number,
  xLabel?: XLabel,
): string {
  const parts: string[] = [];
  for (let i = 0; i <= 3; i++) {
    const v = min + ((max - min) * i) / 3;
    const y = yOf(v);
    parts.push(`<line class="grid" x1="${PL}" y1="${y}" x2="${W - PR}" y2="${y}"/>`);
    parts.push(`<text x="4" y="${y + 3}">${fmtAxis(v)}</text>`);
  }
  const span = tN - t0;
  const step = Math.max(1, Math.round(span / 6));
  for (let t = t0; t <= tN; t += step) {
    parts.push(`<text x="${xFor(t, t0, tN) - 8}" y="${h - 6}">${xLabel ? xLabel(t) : t}</text>`);
  }
  return parts.join("");
}

function playheadMarkup(t: number, t0: number, tN: number, h: number, forkT?: number): string {
  const x = xFor(t, t0, tN);
  const fork =
    forkT !== undefined && forkT > t0
      ? `<line class="fork" x1="${xFor(forkT, t0, tN)}" y1="${PT}" x2="${xFor(forkT, t0, tN)}" y2="${h - PB}"/>`
      : "";
  return fork + `<line class="playhead" x1="${x}" y1="${PT}" x2="${x}" y2="${h - PB}"/>`;
}

export const visibleSpan = (history: readonly Snapshot[], ghost?: Ghost): { t0: number; tN: number } => ({
  t0: history[0].t,
  tN: ghost
    ? Math.max(history[history.length - 1]!.t, ghost.snapshots[ghost.snapshots.length - 1]!.t)
    : history[history.length - 1]!.t,
});

// Dashed after-fork continuation of the trunk, drawn under the active branch.
function ghostLines(
  ghost: Ghost | undefined,
  names: string[],
  colorIndex: (name: string) => number,
  yOf: (v: number) => number,
  t0: number,
  tN: number,
  pick: (s: Snapshot, n: string) => number | undefined,
): string {
  if (!ghost) return "";
  const after = ghost.snapshots.filter((s) => s.t >= ghost.forkT);
  if (after.length < 2) return "";
  return names
    .map((n) => {
      const pts = after.flatMap((s) => {
        const v = pick(s, n);
        return v === undefined ? [] : [`${xFor(s.t, t0, tN)},${yOf(v)}`];
      });
      if (pts.length < 2) return "";
      return `<polyline fill="none" stroke="${colorOf(colorIndex(n))}" stroke-width="1.2" stroke-opacity="0.4" stroke-dasharray="4 3" points="${pts.join(" ")}"/>`;
    })
    .join("");
}

export function renderStocks(
  svg: SVGSVGElement,
  history: readonly Snapshot[],
  playheadT: number,
  mode: ChartMode,
  hidden: ReadonlySet<string>,
  ghost?: Ghost,
  xLabel?: XLabel,
): LegendEntry[] {
  const h = 280;
  if (history.length === 0) {
    svg.innerHTML = "";
    return [];
  }
  const all = stockNamesOf(history);
  const names = all.filter((n) => !hidden.has(n));
  const { t0, tN } = visibleSpan(history, ghost);
  const series = names.map((n) => history.map((s) => s.stocks[n] ?? 0));
  const ghostPick = (s: Snapshot, n: string): number | undefined => s.stocks[n];

  const areas: string[] = [];
  let min = 0;
  let max = 1;
  if (mode === "stacked") {
    // Diverging stack: positives build up from zero, negatives mirror down
    // beneath the axis — clamping to 0 would silently drop real losses.
    const posSum = history.map(() => 0);
    const negSum = history.map(() => 0);
    for (let i = 0; i < history.length; i++)
      for (let j = 0; j < names.length; j++) {
        const v = series[j][i];
        if (v >= 0) posSum[i] += v;
        else negSum[i] += v;
      }
    for (const p of posSum) if (p > max) max = p;
    for (const nSum of negSum) if (nSum < min) min = nSum;
    // Ghost runs stack in the same series order so their redraw sits on the
    // same surface as the active areas; raw values would be off-surface and
    // (in a mixed-sign run) outside the stacked scale entirely.
    const ghostStack = new Map<string, Map<number, number>>();
    if (ghost) {
      for (const n of names) ghostStack.set(n, new Map());
      for (const s of ghost.snapshots) {
        let pos = 0;
        let neg = 0;
        for (const n of names) {
          const v = s.stocks[n] ?? 0;
          if (v >= 0) {
            pos += v;
            ghostStack.get(n)!.set(s.t, pos);
          } else {
            neg += v;
            ghostStack.get(n)!.set(s.t, neg);
          }
        }
        if (pos > max) max = pos;
        if (neg < min) min = neg;
      }
    }
    const yOf = (v: number) => PT + (1 - (v - min) / (max - min)) * (h - PT - PB);
    const posBase = history.map(() => 0);
    const negBase = history.map(() => 0);
    for (let j = 0; j < names.length; j++) {
      const color = colorOf(all.indexOf(names[j]!));
      const top: string[] = [];
      const bottom: string[] = [];
      history.forEach((s, i) => {
        const v = series[j][i];
        const base = v >= 0 ? posBase[i] : negBase[i];
        top.push(`${xFor(s.t, t0, tN)},${yOf(base + v)}`);
        bottom.unshift(`${xFor(s.t, t0, tN)},${yOf(base)}`);
        if (v >= 0) posBase[i] += v;
        else negBase[i] += v;
      });
      areas.push(`<path fill="${color}" fill-opacity="0.55" stroke="${color}" stroke-width="1" d="M${top.join("L")}L${bottom.join("L")}Z"/>`);
    }
    const ghostSvg = ghostLines(
      ghost,
      names,
      (n) => all.indexOf(n),
      yOf,
      t0,
      tN,
      (s, n) => ghostStack.get(n)?.get(s.t),
    );
    svg.innerHTML =
      grid(h, yOf, min, max, t0, tN, xLabel) + ghostSvg + areas.join("") + playheadMarkup(playheadT, t0, tN, h, ghost?.forkT);
  } else {
    min = Infinity;
    max = -Infinity;
    for (const vals of series) for (const v of vals) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
    if (ghost)
      for (const s of ghost.snapshots)
        for (const n of names) {
          const v = s.stocks[n];
          if (v !== undefined) {
            if (v < min) min = v;
            if (v > max) max = v;
          }
        }
    // Hiding every series leaves min/max at their Infinity sentinels; fall back
    // to a unit scale so the grid doesn't render NaN labels.
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      min = 0;
      max = 1;
    } else if (min === max) max = min + 1;
    const yOf = (v: number) => PT + (1 - (v - min) / (max - min)) * (h - PT - PB);
    for (let j = 0; j < names.length; j++) {
      const color = colorOf(all.indexOf(names[j]!));
      const pts = history.map((s, i) => `${xFor(s.t, t0, tN)},${yOf(series[j][i])}`).join(" ");
      areas.push(`<polyline fill="none" stroke="${color}" stroke-width="1.8" points="${pts}"/>`);
    }
    const zero = min < 0 && max > 0 ? `<line class="zero" x1="${PL}" y1="${yOf(0)}" x2="${W - PR}" y2="${yOf(0)}"/>` : "";
    const ghostSvg = ghostLines(ghost, names, (n) => all.indexOf(n), yOf, t0, tN, ghostPick);
    svg.innerHTML =
      grid(h, yOf, min, max, t0, tN, xLabel) + zero + ghostSvg + areas.join("") + playheadMarkup(playheadT, t0, tN, h, ghost?.forkT);
  }

  const snap = snapAtOrBefore(history, playheadT) ?? history[0];
  return all.map((n, i) => ({ name: n, color: colorOf(i), value: snap.stocks[n] ?? 0 }));
}

export function renderDerived(
  svg: SVGSVGElement,
  history: readonly Snapshot[],
  playheadT: number,
  hidden: ReadonlySet<string>,
  ghost?: Ghost,
  xLabel?: XLabel,
): LegendEntry[] {
  // Matches the SVG's viewBox (900x280) so the drawing fills the pane.
  const h = 280;
  if (history.length === 0) {
    svg.innerHTML = "";
    return [];
  }
  const names = derivedNamesOf(history);
  const visible = names.filter((n) => !hidden.has(n));
  // Pane visibility is the chart tabs' job now (main.ts); this only reports
  // whether anything was drawn so the Derived tab can grey itself out when
  // the model derives nothing.
  const { t0, tN } = visibleSpan(history, ghost);
  const paths: string[] = [];
  if (visible.length > 0) {
    // Each derivation gets its own min/max: the pane is a shape probe (curves
    // that live on different scales can't share a y-axis meaningfully); the
    // legend shows the exact value at the playhead.
    visible.forEach((n) => {
      const vals = history.map((s) => s.derived[n] ?? 0);
      let min = Infinity;
      let max = -Infinity;
      for (const v of vals) {
        if (v < min) min = v;
        if (v > max) max = v;
      }
      const ghostAfter = ghost
        ? ghost.snapshots.filter((s) => s.t >= ghost.forkT && s.derived[n] !== undefined)
        : [];
      for (const s of ghostAfter) {
        const v = s.derived[n]!;
        if (v < min) min = v;
        if (v > max) max = v;
      }
      if (min === max) max = min + 1;
      const yOf = (v: number) => PT + (1 - (v - min) / (max - min)) * (h - PT - PB) + 4;
      const pts = history.map((s, i) => `${xFor(s.t, t0, tN)},${yOf(vals[i])}`).join(" ");
      const color = colorOf(names.indexOf(n));
      // non-scaling-stroke: the pane's viewBox stretches non-uniformly
      // (preserveAspectRatio="none"), which would otherwise shrink the
      // 1.6-unit stroke to a sub-pixel hairline on wide/short windows.
      // Dash lengths stay in user units — a 5 3 pattern reads fine at pane scale.
      paths.push(`<polyline fill="none" stroke="${color}" stroke-width="1.6" vector-effect="non-scaling-stroke" stroke-dasharray="5 3" points="${pts}"/>`);
      // the trunk's continuation of this derivation, on the same per-curve scale
      if (ghostAfter.length >= 2) {
        const gpts = ghostAfter.map((s) => `${xFor(s.t, t0, tN)},${yOf(s.derived[n]!)}`).join(" ");
        paths.push(
          `<polyline fill="none" stroke="${color}" stroke-width="1.1" vector-effect="non-scaling-stroke" stroke-opacity="0.35" stroke-dasharray="3 3" points="${gpts}"/>`,
        );
      }
    });
  }
  const rx = W - PR - (xLabel ? 66 : 20);
  svg.innerHTML =
    `<line class="grid" x1="${PL}" y1="${PT}" x2="${W - PR}" y2="${PT}"/>` +
    `<text x="${rx}" y="${h - 6}">${xLabel ? xLabel(tN) : tN}</text>` +
    `<text x="${PL}" y="${h - 6}">${xLabel ? xLabel(t0) : t0}</text>` +
    paths.join("") +
    playheadMarkup(playheadT, t0, tN, h, ghost?.forkT);

  const snap = snapAtOrBefore(history, playheadT) ?? history[0];
  return names.map((n, i) => ({ name: `~${n}`, color: colorOf(i), value: snap.derived[n] ?? 0 }));
}

// Side-by-side comparison as a single honest view: per stock, branch minus
// trunk after the fork point — "how much better off does this what-if make me?"
export function renderDiff(
  svg: SVGSVGElement,
  trunk: readonly Snapshot[],
  branch: readonly Snapshot[],
  forkT: number,
  playheadT: number,
  hidden: ReadonlySet<string>,
  xLabel?: XLabel,
): LegendEntry[] {
  const h = 150;
  if (trunk.length === 0 || branch.length === 0) {
    svg.innerHTML = "";
    return [];
  }
  const all = stockNamesOf(branch);
  const names = all.filter((n) => !hidden.has(n));
  const t0 = branch[0].t;
  const tN = Math.max(trunk[trunk.length - 1]!.t, branch[branch.length - 1]!.t);
  const trunkAt = new Map(trunk.map((s) => [s.t, s]));
  let min = 0;
  let max = 1;
  const deltas = new Map<string, { t: number; d: number }[]>();
  for (const n of names) {
    const pts: { t: number; d: number }[] = [];
    for (const s of branch) {
      if (s.t <= forkT) continue; // the shared prefix is diff-zero by construction
      const v = s.stocks[n];
      const bv = trunkAt.get(s.t)?.stocks[n];
      if (v === undefined || bv === undefined) continue;
      const d = v - bv;
      pts.push({ t: s.t, d });
      if (d < min) min = d;
      if (d > max) max = d;
    }
    deltas.set(n, pts);
  }
  if (min === max) max = min + 1;
  const yOf = (v: number) => PT + (1 - (v - min) / (max - min)) * (h - PT - PB);
  const lines: string[] = [];
  for (const n of names) {
    const pts = deltas.get(n)!;
    if (pts.length < 2) continue;
    lines.push(
      `<polyline fill="none" stroke="${colorOf(all.indexOf(n))}" stroke-width="1.6" points="${pts
        .map((p) => `${xFor(p.t, t0, tN)},${yOf(p.d)}`)
        .join(" ")}"/>`,
    );
  }
  const rx = W - PR - (xLabel ? 66 : 20);
  svg.innerHTML =
    `<line class="grid" x1="${PL}" y1="${PT}" x2="${W - PR}" y2="${PT}"/>` +
    `<text x="4" y="${PT + 8}">Δ vs trunk</text>` +
    `<text x="${PL}" y="${h - 6}">${xLabel ? xLabel(forkT) : forkT}</text>` +
    `<text x="${rx}" y="${h - 6}">${xLabel ? xLabel(tN) : tN}</text>` +
    (min < 0 && max > 0 ? `<line class="zero" x1="${PL}" y1="${yOf(0)}" x2="${W - PR}" y2="${yOf(0)}"/>` : "") +
    lines.join("") +
    playheadMarkup(playheadT, t0, tN, h, forkT);

  const snap = branch.find((s) => s.t === playheadT);
  const bsnap = trunk.find((s) => s.t === playheadT);
  return all.map((n, i) => {
    const v = snap?.stocks[n];
    const bv = bsnap?.stocks[n];
    return { name: `Δ${n}`, color: colorOf(i), value: v !== undefined && bv !== undefined ? v - bv : 0 };
  });
}

// Monte Carlo percentile bands (milestone 8): per name paint the outer
// percentile range (first/last label, e.g. p10–p90), the inner range one
// level in (e.g. p25–p75) when present, and the median line on top. Stocks
// share one y-axis; derived quantities keep the plain pane's per-curve scale.
export function renderBands(
  svg: SVGSVGElement,
  summary: PercentileSummary,
  playheadT: number,
  hidden: ReadonlySet<string>,
  opts: {
    kind: "stocks" | "derived";
    h: number;
    perSeries?: boolean | undefined;
    title?: string | undefined;
    forkT?: number | undefined;
    xLabel?: XLabel | undefined;
  },
): LegendEntry[] {
  const { kind, h } = opts;
  const { rows, labels } = summary;
  if (rows.length === 0 || labels.length === 0) {
    svg.innerHTML = "";
    return [];
  }
  const all: string[] = [];
  for (const r of rows) {
    for (const k of Object.keys(kind === "stocks" ? r.stocks : r.derived)) {
      if (!all.includes(k)) all.push(k);
    }
  }
  const outerLow = labels[0]!;
  const outerHigh = labels[labels.length - 1]!;
  const innerLow = labels.length >= 3 ? labels[1]! : undefined;
  const innerHigh = labels.length >= 3 ? labels[labels.length - 2]! : undefined;
  const medLabel = labels.includes("p50") ? "p50" : labels[Math.floor(labels.length / 2)]!;
  const t0 = rows[0]!.t;
  const tN = rows[rows.length - 1]!.t;

  const seriesOf = (name: string) => {
    const t: number[] = [];
    const low: number[] = [];
    const high: number[] = [];
    const iLow: number[] = [];
    const iHigh: number[] = [];
    const med: number[] = [];
    for (const r of rows) {
      const s = (kind === "stocks" ? r.stocks : r.derived)[name];
      if (!s || !(outerLow in s) || !(outerHigh in s)) continue;
      t.push(r.t);
      low.push(s[outerLow]!);
      high.push(s[outerHigh]!);
      if (innerLow !== undefined && innerHigh !== undefined && innerLow in s && innerHigh in s) {
        iLow.push(s[innerLow]!);
        iHigh.push(s[innerHigh]!);
      }
      const m = s[medLabel];
      if (m !== undefined) med.push(m);
    }
    return { t, low, high, iLow, iHigh, med };
  };

  const visible = all.filter((n) => !hidden.has(n));
  const series = visible.map((n) => ({ name: n, s: seriesOf(n) }));

  const bandPath = (
    t: readonly number[],
    top: readonly number[],
    bottom: readonly number[],
    color: string,
    opacity: number,
    yOf: (v: number) => number,
  ): string => {
    if (t.length < 2) return "";
    const up = top.map((v, i) => `${xFor(t[i]!, t0, tN)},${yOf(v)}`);
    const down = bottom.map((v, i) => `${xFor(t[i]!, t0, tN)},${yOf(v)}`).reverse();
    return `<path fill="${color}" fill-opacity="${opacity}" stroke="none" d="M${up.join("L")}L${down.join("L")}Z"/>`;
  };
  const medianPath = (
    t: readonly number[],
    med: readonly number[],
    color: string,
    yOf: (v: number) => number,
  ): string => {
    if (med.length < 2) return "";
    // Median points are a subset of the tick series; pair them by value
    // order — every present percentile is present here, so t and med line up.
    const pts = med.map((v, i) => `${xFor(t[Math.min(i, t.length - 1)]!, t0, tN)},${yOf(v)}`).join(" ");
    return `<polyline fill="none" stroke="${color}" stroke-width="1.8" points="${pts}"/>`;
  };

  const parts: string[] = [];
  if (!opts.perSeries) {
    let min = Infinity;
    let max = -Infinity;
    for (const { s } of series) {
      for (const v of s.low) if (v < min) min = v;
      for (const v of s.high) if (v > max) max = v;
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      min = 0;
      max = 1;
    } else if (min === max) max = min + 1;
    const yOf = (v: number) => PT + (1 - (v - min) / (max - min)) * (h - PT - PB);
    parts.push(grid(h, yOf, min, max, t0, tN, opts.xLabel));
    for (const { name, s } of series) {
      const color = colorOf(all.indexOf(name));
      parts.push(bandPath(s.t, s.high, s.low, color, 0.15, yOf));
      if (s.iLow.length >= 2) parts.push(bandPath(s.t, s.iHigh, s.iLow, color, 0.25, yOf));
      parts.push(medianPath(s.t, s.med, color, yOf));
    }
  } else {
    for (const { name, s } of series) {
      let min = Infinity;
      let max = -Infinity;
      for (const v of s.low) if (v < min) min = v;
      for (const v of s.high) if (v > max) max = v;
      if (!Number.isFinite(min) || !Number.isFinite(max)) continue;
      if (min === max) max = min + 1;
      // Per-curve scale, same +4 inset as the plain derived pane.
      const yOf = (v: number) => PT + (1 - (v - min) / (max - min)) * (h - PT - PB) + 4;
      const color = colorOf(all.indexOf(name));
      parts.push(bandPath(s.t, s.high, s.low, color, 0.15, yOf));
      if (s.iLow.length >= 2) parts.push(bandPath(s.t, s.iHigh, s.iLow, color, 0.25, yOf));
      parts.push(medianPath(s.t, s.med, color, yOf));
    }
    const rx = W - PR - (opts.xLabel ? 66 : 20);
    parts.push(
      `<line class="grid" x1="${PL}" y1="${PT}" x2="${W - PR}" y2="${PT}"/>` +
        `<text x="4" y="${PT + 8}">${opts.title ?? "mc ~"}</text>` +
        `<text x="${rx}" y="${h - 6}">${opts.xLabel ? opts.xLabel(tN) : tN}</text>` +
        `<text x="${PL}" y="${h - 6}">${opts.xLabel ? opts.xLabel(t0) : t0}</text>`,
    );
  }
  svg.innerHTML = parts.join("") + playheadMarkup(playheadT, t0, tN, h, opts.forkT);

  let row = rows[0]!;
  for (const r of rows) {
    if (r.t <= playheadT) row = r;
    else break;
  }
  return all.map((n, i) => {
    const s = (kind === "stocks" ? row.stocks : row.derived)[n];
    return { name: kind === "derived" ? `~${n}` : n, color: colorOf(i), value: s?.[medLabel] ?? 0 };
  });
}

export { fmtNum };
