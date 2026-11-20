// How Physique writes its trend numbers (#942), shared by the server's trend line and the
// widget's change chips so both say the same thing. Plain functions: no server-only imports.

/** A signed number with `digits` decimals and the true minus sign: "+0.4", "−1.8", "±0.0". */
export function signed(v: number, digits = 1): string {
  const abs = Math.abs(v).toFixed(digits)
  if (Number(abs) === 0) return `±${abs}`
  return v > 0 ? `+${abs}` : `−${abs}`
}

/** A weight change a week: one decimal, or two when one rounds to 0.0: "−0.4", "+0.04", "±0.00". */
export function signedPerWeek(v: number): string {
  return Math.abs(v).toFixed(1) === '0.0' ? signed(v, 2) : signed(v)
}
