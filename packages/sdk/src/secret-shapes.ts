// Secret-shaped strings: the one list both the commit guard (scripts/lib/guards.ts) and core's
// memory store (#151) refuse. Pure and dependency-free, so a script imports it by path and core
// through the SDK. A shape names its kind only; nothing here ever returns the matched text.

/** Each shape: the kind a refusal names, and the pattern that finds it. */
export const SECRET_SHAPES: readonly { kind: string; pattern: RegExp }[] = [
  { kind: 'Anthropic API key', pattern: /sk-ant-[A-Za-z0-9_-]{20,}/ },
  { kind: 'xAI API key', pattern: /\bxai-[A-Za-z0-9]{40,}/ },
  { kind: 'OpenAI-style API key', pattern: /\bsk-(proj-)?[A-Za-z0-9]{32,}/ },
  { kind: 'Telegram bot token', pattern: /\b\d{8,10}:AA[A-Za-z0-9_-]{30,}/ },
  { kind: 'GitHub token', pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}/ },
  { kind: 'GitHub token', pattern: /\bgithub_pat_[A-Za-z0-9_]{80,}/ },
  { kind: 'private key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { kind: 'JSON web token', pattern: /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/ },
  { kind: 'Silas Portals API token', pattern: /\bwb_[A-Za-z0-9_-]{40,}/ },
]

/** The kind of the first secret shape in `text`, or null when it holds none. */
export function secretShapeIn(text: string): string | null {
  return SECRET_SHAPES.find((s) => s.pattern.test(text))?.kind ?? null
}
