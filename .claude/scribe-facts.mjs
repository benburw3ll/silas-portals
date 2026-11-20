// scribe-facts.mjs <plugin-id | path>...: this repo's facts view for the user-level scribe, whose
// facts.mjs runs it with the same arguments from the checkout. The facts "What exists today" is
// written from, without reading the files. For a plugin id: its manifest line, every action and
// event in contract.ts with the first line of its description and the top-level keys of its output,
// the widget's frame (family, title, width), what it imports from @silas/ui and @silas/sdk, its
// size, how many inline style objects it has, its exported and top-level functions, and its test
// files. For a path: the file's size, imports, exports and top-level functions. Text parsing only,
// no TypeScript compile, so it is a map of the file, not a proof: open the file for the lines the
// scope depends on. Self-contained: no imports from the scribe's lib.mjs.
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const log = (...parts) => console.error(...parts)
function readFile(path) {
  try {
    const text = readFileSync(path, 'utf8')
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  } catch {
    return null
  }
}

const rest = process.argv.slice(2).filter((a) => !a.startsWith('--'))
if (!rest.length) {
  log('usage: facts.mjs <plugin-id | path>...')
  process.exit(2)
}
const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', windowsHide: true }).trim()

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

function file(path) {
  const full = join(root, path)
  if (statSync(full).isDirectory()) {
    console.log(`\n## ${path}/: ${readdirSync(full).join(', ')}`)
    return
  }
  const src = readFile(full) ?? ''
  console.log(`\n## ${relative(root, full).replace(/\\/g, '/')}: ${src.split('\n').length} lines`)
  const imports = [...src.matchAll(/import (?:type )?\{([^}]+)\} from '([^']+)'/g)].map((m) => `${m[2]} { ${m[1].replace(/\s+/g, ' ').trim()} }`)
  if (imports.length) console.log(`- imports: ${imports.join('; ')}`)
  const exports = [...src.matchAll(/^export (?:default )?(?:async )?(?:function|const|class|interface|type) (\w+)/gm)].map((m) => m[1])
  if (exports.length) console.log(`- exports: ${exports.join(', ')}`)
  const fns = [...src.matchAll(/^(?:async )?function (\w+)/gm)].map((m) => m[1])
  if (fns.length) console.log(`- functions: ${fns.join(', ')}`)
  const head = src.split('\n').filter((l) => l.startsWith('//')).slice(0, 6).map((l) => l.replace(/^\/\/\s?/, '')).join(' ')
  if (head) console.log(`- the file says: ${head.slice(0, 400)}`)
}
