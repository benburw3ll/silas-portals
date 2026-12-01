// The one conversion Quit That makes (#1356): between mass units, so a product's potency (the
// share of its size that is the dose) gives a dose in the habit's unit: 1 g × 28 % = 280 mg.
// mcg, mg, g and kg only, ignoring case: no volume, no count and nothing substance-specific.

/** Milligrams in one of each mass unit. */
const MG: Readonly<Record<string, number>> = { mcg: 0.001, mg: 1, g: 1000, kg: 1_000_000 }

/** Milligrams in one `unit`, or null when it isn't a mass unit. */
export const mgIn = (unit: string | null): number | null =>
  unit === null ? null : (MG[unit.trim().toLowerCase()] ?? null)

/** How many `to` one `from` is, when both are mass units; else null. */
export function massFactor(from: string | null, to: string | null): number | null {
  const a = mgIn(from)
  const b = mgIn(to)
  return a === null || b === null ? null : a / b
}
