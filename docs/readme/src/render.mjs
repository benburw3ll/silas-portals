// Renders the README mockups (the HTML pages next to this file) to PNGs in docs/readme/, with a
// headless Chrome or Edge. Run it after changing a page:
//   node docs/readme/src/render.mjs [page ...]
// Set CHROME to the browser's path if it isn't found.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const out = dirname(here)

/** Each page, its size in CSS pixels and its pixel ratio: sharp at README width, not heavier. */
const SHOTS = {
  desktop: { width: 1600, height: 900, scale: 1.25 },
  widgets: { width: 1464, height: 1000, scale: 1.25 },
  telegram: { width: 980, height: 900, scale: 1.5 },
}

const browser = [
  process.env.CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((p) => p && existsSync(p))
if (!browser) {
  console.error('No Chrome or Edge found. Set CHROME to its path.')
  process.exit(1)
}

const pages = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(SHOTS)
const profile = mkdtempSync(join(tmpdir(), 'wb-readme-'))
try {
  for (const page of pages) {
    const size = SHOTS[page]
    if (!size) throw new Error(`Unknown page ${page}; pages: ${Object.keys(SHOTS).join(', ')}`)
    const png = join(out, `${page}.png`)
    execFileSync(browser, [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      `--force-device-scale-factor=${size.scale}`,
      '--default-background-color=00000000',
      '--virtual-time-budget=3000',
      `--user-data-dir=${profile}`,
      `--window-size=${size.width},${size.height}`,
      `--screenshot=${png}`,
      pathToFileURL(join(here, `${page}.html`)).href,
    ])
    console.log(`${page}.png  ${(statSync(png).size / 1024).toFixed(0)} KB`)
  }
} finally {
  rmSync(profile, { recursive: true, force: true })
}
