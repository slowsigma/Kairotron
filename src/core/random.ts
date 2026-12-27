// Monte Carlo randomness (milestone 8): deterministic by default, stochastic
// only under an explicit seed. splitmix32 is the uniform source (small,
// well-mixed, exact in 32-bit integers); normal draws use Box-Muller with the
// spare cached *inside* the stream, so a path's draw sequence depends only on
// (seed, path) — never on wall-clock, iteration order, or worker scheduling.
// Student-t draws consume a variable (but deterministic) number of uniforms
// per call; replaying the same call sequence always rebuilds the same stream.

export class Rng {
  private state: number;
  private spare: number | undefined;

  constructor(seed: number) {
    if (!Number.isInteger(seed)) throw new Error(`Rng seed must be an integer (got ${seed})`);
    this.state = seed >>> 0;
  }

  // Uniform in [0, 1).
  uniform(): number {
    this.state = (this.state + 0x9e3779b9) >>> 0;
    let z = this.state;
    z = Math.imul(z ^ (z >>> 16), 0x21f0aaad);
    z = Math.imul(z ^ (z >>> 15), 0x735a2d97);
    z = (z ^ (z >>> 15)) >>> 0;
    return z / 0x100000000;
  }

  // Standard normal. One uniform pair yields two draws; the spare keeps the
  // stream aligned no matter how many normals the consumer asks for.
  normal(): number {
    if (this.spare !== undefined) {
      const s = this.spare;
      this.spare = undefined;
      return s;
    }
    let u = 0;
    do {
      u = this.uniform();
    } while (u < 1e-12); // keep log(u) finite
    const v = this.uniform();
    const m = Math.sqrt(-2 * Math.log(u));
    const a = 2 * Math.PI * v;
    this.spare = m * Math.sin(a);
    return m * Math.cos(a);
  }

  // Standard Student-t with `df` degrees of freedom: Z / sqrt(chi2_df / df).
  // Mean 0; variance df/(df-2) for df > 2, infinite below. The chi-squared
  // comes from a Gamma(df/2, scale 2) via Marsaglia-Tsang rejection sampling —
  // it consumes a data-dependent number of normals/uniforms, all from this
  // stream, so reproducibility per (seed, path) is preserved.
  studentT(df: number): number {
    if (!Number.isFinite(df) || df <= 0) {
      throw new Error(`studentT() degrees of freedom must be finite and positive (got ${df})`);
    }
    const chi2 = 2 * this.gamma(df / 2);
    return this.normal() / Math.sqrt(chi2 / df);
  }

  // Gamma(shape, scale 1), Marsaglia-Tsang "quick approximation" rejection
  // sampler; shape < 1 uses the standard boost G(a) = G(a+1) * U^(1/a).
  private gamma(shape: number): number {
    if (shape < 1) {
      const boosted = this.gamma(shape + 1);
      let u = 0;
      do {
        u = this.uniform();
      } while (u === 0); // keep pow(u, 1/shape) a valid rescale
      return boosted * Math.pow(u, 1 / shape);
    }
    const d = shape - 1 / 3;
    const c = 1 / Math.sqrt(9 * d);
    for (;;) {
      let x: number;
      let v: number;
      do {
        x = this.normal();
        v = 1 + c * x;
      } while (v <= 0); // the transform needs a positive cube
      v = v * v * v;
      let u = 0;
      do {
        u = this.uniform();
      } while (u === 0); // keep log(u) finite
      const x2 = x * x;
      if (u < 1 - 0.0331 * x2 * x2) return d * v; // squeeze
      if (Math.log(u) < 0.5 * x2 + d * (1 - v + Math.log(v))) return d * v;
    }
  }
}

// Per-path seeding: path i of master seed s gets its own well-mixed stream,
// so adding or reordering paths never shifts another path's draws.
export function pathSeed(seed: number, path: number): number {
  if (!Number.isInteger(seed) || !Number.isInteger(path)) {
    throw new Error(`path seed needs integer seed and path index (got ${seed}, ${path})`);
  }
  let z = (Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(path + 0x165667b1, 0xc2b2ae35)) >>> 0;
  z = (z ^ (z >>> 13)) >>> 0;
  z = Math.imul(z, 0x27d4eb2f) >>> 0;
  return (z ^ (z >>> 16)) >>> 0;
}
