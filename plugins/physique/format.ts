// How Physique writes its trend numbers (#942), shared by the server's trend line and the
// widget's change chips so both say the same thing. Plain functions: no server-only imports.

/** A signed number with `digits` decimals and the true minus sign: "+0.4", "−1.8", "±0.0". */
export function signed(v: number, digits = 1): string {
  const abs = Math.abs(v).toFixed(digits)
  if (Number(abs) === 0) return `±${abs}`
  return v > 0 ? `+${abs}` : `−${abs}`
}

/** How far apart two days are, in words: "4 weeks" for whole weeks, else "30 days". */
export function apartWords(days: number): string {
  if (days % 7 !== 0) return `${String(days)} day${days === 1 ? '' : 's'}`
  const weeks = days / 7
  return `${String(weeks)} week${weeks === 1 ? '' : 's'}`
}
