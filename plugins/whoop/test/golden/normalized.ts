// The golden *.expected.json files are v0.1's own output, frozen. Where v0.1 had no value to
// round, PowerShell wrote `{}`; the plugin writes null. This reads them the plugin's way.
export function normalized(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalized)
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value)
    if (entries.length === 0) return null
    return Object.fromEntries(entries.map(([k, v]) => [k, normalized(v)]))
  }
  return value
}
