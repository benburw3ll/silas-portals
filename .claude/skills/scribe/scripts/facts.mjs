// facts.mjs <plugin-id | path>...: the facts "What exists today" is written from, without reading
// the files. For a plugin id: its manifest line, every action and event in contract.ts with the
// first line of its description and the top-level keys of its output, the widget's frame (family,
// title, width), what it imports from @silas/ui and @silas/sdk, its size, how many inline style
// objects it has, its exported and top-level functions, and its test files. For a path: the file's
// size, imports, exports and top-level functions (a Rust file: its pub and private items and the
// crates it uses); for a folder: each file with its line count and first comment line. Text
// parsing only, no TypeScript compile, so it is a map of the file, not a proof: open the file for
// the lines the scope depends on.
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { docsRoot, log, parseArgs, readFile } from './lib.mjs'

const { rest } = parseArgs(process.argv.slice(2), [])
if (!rest.length) {
  log('usage: facts.mjs <plugin-id | path>...')
  process.exit(2)
}
const root = docsRoot()

for (const arg of rest) {
  const pluginDir = join(root, 'plugins', arg)
  if (existsSync(join(pluginDir, 'manifest.ts'))) plugin(arg, pluginDir)
  else if (existsSync(join(root, arg))) file(arg)
  else log(`${arg}: no plugin and no file`)
}

function plugin(id, dir) {
  console.log(`\n## plugins/${id}`)
  const manifest = readFile(join(dir, 'manifest.ts')) ?? ''
  const name = /name:\s*'([^']+)'/.exec(manifest)?.[1]
  const widget = /widget[s]?:/.test(manifest) || existsSync(join(dir, 'ui/index.tsx'))
  console.log(`- manifest: name "${name ?? '?'}", ${widget ? 'has a widget' : 'no widget'}${/callbackPorts/.test(manifest) ? ', callback ports' : ''}${/experimental/.test(manifest) ? ', experimental' : ''}`)

  const contract = readFile(join(dir, 'contract.ts')) ?? ''
  const defs = [...contract.matchAll(/export const (\w+) = (defineAction|defineEvent|defineJob)\(\{([\s\S]*?)\n\}\)/g)]
  for (const [, sym, kind, body] of defs) {
    const n = /(?:name|topic):\s*'([^']+)'/.exec(body)?.[1] ?? '?'
    const desc = /description:\s*(?:'([^']*)'|"([^"]*)"|`([^`]*)`)/.exec(body)
    const d = (desc?.[1] ?? desc?.[2] ?? desc?.[3] ?? '').split('. ')[0].slice(0, 110)
    const out = /(?:output|payload):\s*(\w+)/.exec(body)?.[1]?.replace(/^z$/, 'inline')
    const tool = /tool:\s*false/.test(body) ? ', not a tool' : ''
    console.log(`- ${kind.replace('define', '').toLowerCase()} \`${n}\` (\`${sym}\`${out ? `, output \`${out}\`` : ''}${tool}): ${d}`)
  }
  // The top-level keys of each zod object the contract exports, which is what a widget can show.
  for (const [, sym, body] of contract.matchAll(/export const (\w+) = z\.object\(\{([\s\S]*?)\n\}\)/g)) {
    const keys = [...body.matchAll(/^\s{2}(\w+):/gm)].map((m) => m[1])
    if (keys.length) console.log(`- \`${sym}\` keys: ${keys.join(', ')}`)
  }
  const ui = join(dir, 'ui/index.tsx')
  if (existsSync(ui)) {
    const src = readFile(ui) ?? ''
    const lines = src.split('\n').length
    const frame = /<WidgetFrame([\s\S]*?)>/.exec(src)?.[1] ?? ''
    const prop = (p) => new RegExp(`${p}=\\{?["']?([^"'}\\n]+)`).exec(frame)?.[1]?.trim()
    const imports = (mod) => /import \{([^}]+)\} from '@silas\/ui'/.exec(src)?.[1] && new RegExp(`import \\{([^}]+)\\} from '${mod}'`).exec(src)?.[1].replace(/\s+/g, ' ').replace(/type \w+,?/g, '').trim()
    const styles = (src.match(/style=\{\{/g) ?? []).length + (src.match(/: CSSProperties = \{/g) ?? []).length
    const fns = [...src.matchAll(/^(?:export default )?function (\w+)/gm)].map((m) => m[1])
    console.log(`- ui/index.tsx: ${lines} lines; WidgetFrame family ${prop('family') ?? '?'}, title ${prop('title') ?? '(computed)'}, width ${prop('width') ?? '(none)'}; ${styles} inline style objects`)
    console.log(`  - from @silas/ui: ${imports('@silas/ui') ?? 'nothing'}`)
    console.log(`  - from @silas/sdk/react: ${imports('@silas/sdk/react') ?? 'nothing'}`)
    console.log(`  - functions: ${fns.join(', ')}`)
    const head = src.split('\n').filter((l) => l.startsWith('//')).slice(0, 6).map((l) => l.replace(/^\/\/\s?/, '')).join(' ')
    if (head) console.log(`  - the file says: ${head.slice(0, 400)}`)
  }
  const tests = existsSync(join(dir, 'test')) ? readdirSync(join(dir, 'test')).filter((f) => /\.test\.tsx?$/.test(f)) : []
  console.log(`- tests: ${tests.length ? tests.join(', ') : 'none'}${tests.some((t) => /widget/.test(t)) ? '' : ' (no widget render test; plugins/hue/test/widget.test.tsx is the pattern)'}`)
  const server = join(dir, 'server')
  if (existsSync(server)) console.log(`- server/: ${readdirSync(server).join(', ')}`)
}

/** Files worth a line count and a first comment (the loop above runs before any const here). */
function isText(name) {
  return /\.(?:ts|tsx|mjs|js|rs|css|md|json|toml|yml|yaml|ps1|cmd|sh)$/.test(name)
}
/** The first comment line of a file, as a one-line summary. */
function firstComment(src) {
  const line = src.split('\n').find((l) => /^\s*(\/\/|\/\*\*?|#)(?!!)/.test(l) && !/eslint|@ts-|prettier/.test(l))
  return line?.replace(/^\s*(\/\/|\/\*\*?|#)\s?/, '').replace(/\*\/\s*$/, '').trim() ?? ''
}

/** A folder: each file with its line count and first comment line, each subfolder with its count. */
function dir(path, full) {
  const entries = readdirSync(full, { withFileTypes: true }).sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
  console.log(`\n## ${path.replace(/\/$/, '')}/`)
  for (const e of entries) {
    if (e.isDirectory()) {
      console.log(`- ${e.name}/: ${readdirSync(join(full, e.name)).length} entries`)
      continue
    }
    if (!isText(e.name)) {
      console.log(`- ${e.name}`)
      continue
    }
    const src = readFile(join(full, e.name)) ?? ''
    const first = firstComment(src)
    console.log(`- ${e.name}: ${src.split('\n').length} lines${first ? `: ${first.slice(0, 140)}` : ''}`)
  }
}

/** A Rust file: its pub and private items by kind, and the crates and modules it uses. */
function rust(src) {
  const items = [...src.matchAll(/^\s*(pub(?:\([^)]*\))? )?(?:async )?(?:unsafe )?(fn|struct|enum|trait|const|static|type|mod) (\w+)/gm)]
  const list = (own) => items.filter((m) => Boolean(m[1]) === own).map((m) => `${m[2]} ${m[3]}`)
  const pub = list(true)
  const priv = list(false)
  if (pub.length) console.log(`- pub: ${pub.join(', ')}`)
  if (priv.length) console.log(`- private: ${priv.join(', ')}`)
  const uses = [...new Set([...src.matchAll(/^use ((?:crate|super|self)(?:::\w+)?|\w+)/gm)].map((m) => m[1]))]
  if (uses.length) console.log(`- uses: ${uses.join(', ')}`)
  const head = src.split('\n').filter((l) => l.startsWith('//')).slice(0, 8).map((l) => l.replace(/^\/\/[/!]?\s?/, '')).join(' ')
  if (head) console.log(`- the file says: ${head.slice(0, 600)}`)
}

function file(path) {
  const full = join(root, path)
  if (statSync(full).isDirectory()) {
    dir(path, full)
    return
  }
  const src = readFile(full) ?? ''
  console.log(`\n## ${relative(root, full).replace(/\\/g, '/')}: ${src.split('\n').length} lines`)
  if (/\.rs$/.test(path)) {
    rust(src)
    return
  }
  const imports = [...src.matchAll(/import (?:type )?\{([^}]+)\} from '([^']+)'/g)].map((m) => `${m[2]} { ${m[1].replace(/\s+/g, ' ').trim()} }`)
  if (imports.length) console.log(`- imports: ${imports.join('; ')}`)
  const exports = [...src.matchAll(/^export (?:default )?(?:async )?(?:function|const|class|interface|type) (\w+)/gm)].map((m) => m[1])
  if (exports.length) console.log(`- exports: ${exports.join(', ')}`)
  const fns = [...src.matchAll(/^(?:async )?function (\w+)/gm)].map((m) => m[1])
  if (fns.length) console.log(`- functions: ${fns.join(', ')}`)
  const head = src.split('\n').filter((l) => l.startsWith('//')).slice(0, 6).map((l) => l.replace(/^\/\/\s?/, '')).join(' ')
  if (head) console.log(`- the file says: ${head.slice(0, 400)}`)
}
