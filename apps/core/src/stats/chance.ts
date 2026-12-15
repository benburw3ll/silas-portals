// How likely chance alone explains a result (ADR-0095): two-sided p values from a t or a z, and
// Holm's correction over every question asked in one run. The finder (notices/find.ts) asks dozens
// of questions a night, and about one in twenty passes a plain 95% check by luck; the owner's own
// question (`compare`, `correlate`, …) is one question and needs no correction. Pure maths.

/** ln Γ(x) for x > 0 (Lanczos, 1e-10 or better). */
function lnGamma(x: number): number {
  const c = [
    76.18009172947146, -86.50532032941678, 24.01409824083091, -1.231739572450155,
    0.1208650973866179e-2, -0.5395239384953e-5,
  ]
  const t = x + 5.5
  let sum = 1.000000000190015
  for (const [i, k] of c.entries()) sum += k / (x + 1 + i)
  return (x + 0.5) * Math.log(t) - t + Math.log((2.5066282746310007 * sum) / x)
}

/** The regularized incomplete beta I_x(a, b), by Lentz's continued fraction. */
function beta(x: number, a: number, b: number): number {
  if (x <= 0) return 0
  if (x >= 1) return 1
  // The fraction converges fast on this side only; the other side is its mirror.
  if (x > (a + 1) / (a + b + 2)) return 1 - beta(1 - x, b, a)
  const tiny = 1e-300
  const safe = (v: number) => (Math.abs(v) < tiny ? tiny : v)
  let c = 1
  let d = 1 / safe(1 - ((a + b) * x) / (a + 1))
  let h = d
  for (let m = 1; m <= 300; m++) {
    const even = (m * (b - m) * x) / ((a + 2 * m - 1) * (a + 2 * m))
    d = 1 / safe(1 + even * d)
    c = safe(1 + even / c)
    h *= d * c
    const odd = (-(a + m) * (a + b + m) * x) / ((a + 2 * m) * (a + 2 * m + 1))
    d = 1 / safe(1 + odd * d)
    c = safe(1 + odd / c)
    const step = d * c
    h *= step
    if (Math.abs(step - 1) < 1e-12) break
  }
  const front = Math.exp(
    lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x),
  )
  return (front * h) / a
}

/** The two-sided p of Student's `t` at `df` degrees of freedom; 1 with none. */
export function pOfT(t: number, df: number): number {
  if (Number.isNaN(t) || df <= 0) return 1
  if (!Number.isFinite(t)) return 0
  return beta(df / (df + t * t), df / 2, 0.5)
}

/** The two-sided p of a normal `z`: a t with so many degrees that the two are the same. */
export const pOfZ = (z: number): number => pOfT(z, 1e4)

/**
 * Holm's correction: which of `ps`, the p values of every question asked together, hold with at
 * most `alpha` chance that even one of them is luck. In the order given.
 */
export function holm(ps: readonly number[], alpha: number): boolean[] {
  const order = ps.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p)
  const out = new Array<boolean>(ps.length).fill(false)
  for (const [rank, { p, i }] of order.entries()) {
    if (p > alpha / (ps.length - rank)) break
    out[i] = true
  }
  return out
}
