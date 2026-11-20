// `pnpm desktop dev --selftest <report.json>`: where the report goes. The shell runs under
// `cargo run` in apps/desktop/src-tauri and writes the report relative to that folder, while
// scripts/desktop.ts reads it relative to its own; so a relative path is made absolute first,
// against the folder pnpm was run from, and both read and write the same file.
import { resolve } from 'node:path'

/**
 * The shell's arguments with the report's path after `--selftest` made absolute against `base`,
 * and that path; the arguments as given and no report when there is no `--selftest <path>`.
 */
export function selftestReport(
  args: readonly string[],
  base: string,
): { args: string[]; report: string | undefined } {
  const at = args.indexOf('--selftest')
  const given = at === -1 ? undefined : args[at + 1]
  if (given === undefined) return { args: [...args], report: undefined }
  const report = resolve(base, given)
  return { args: args.map((a, i) => (i === at + 1 ? report : a)), report }
}
