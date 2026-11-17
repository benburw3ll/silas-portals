// Bakes the tower door's jambs once (#595): the ring's lower half and the field's rim, unrolled
// straight as unroll.tsx does it, into one derived layer, apps/ui/public/scene/door-jambs.webp.
// Dev only, run by hand when the ring or the field layer changes, with the dev server up:
//   node apps/ui/src/prototype/gate-door/bake-jambs.mjs http://127.0.0.1:5184
// The sheet holds four strips side by side: the ring's left and right, then the field's left and
// right, each sampled 1240 px long (twice the 620 px a jamb is drawn at, for a 150% monitor).
/* global Image, ImageData, document -- bake() runs in the page, not in Node */
import { writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

const require = createRequire(new URL('../../../package.json', import.meta.url))
const { chromium } = require('@playwright/test')
const base = process.argv[2] ?? 'http://127.0.0.1:5184'
const out = new URL('../../../public/scene/door-jambs.webp', import.meta.url)

/** In the page: each strip of the band, sampled bilinear, `k` sheet px to one image px. */
const bake = async () => {
  const LENGTH = 1240
  const load = (src) =>
    new Promise((resolve, reject) => {
      const img = new Image()
      img.onload = () => {
        const c = document.createElement('canvas')
        c.width = img.naturalWidth
        c.height = img.naturalHeight
        const ctx = c.getContext('2d', { willReadFrequently: true })
        ctx.drawImage(img, 0, 0)
        resolve(ctx.getImageData(0, 0, c.width, c.height))
      }
      img.onerror = reject
      img.src = src
    })
  const [ring, field] = await Promise.all([
    load('/scene/gate-ring.webp'),
    load('/scene/gate-field.webp'),
  ])
  // As GateDoor.tsx: the door is 760 wide, so the jambs (620 tall) run 620 / (760 / 1440) image px.
  const length = 620 / (760 / 1440)
  const k = LENGTH / length
  const strips = [
    { src: ring, outer: 720, inner: 545, side: 'left' },
    { src: ring, outer: 720, inner: 545, side: 'right' },
    { src: field, outer: 720, inner: 420, side: 'left' },
    { src: field, outer: 720, inner: 420, side: 'right' },
  ].map((s) => ({ ...s, width: Math.round((s.outer - s.inner) * k) }))
  const sheet = new ImageData(
    strips.reduce((w, s) => w + s.width, 0),
    LENGTH,
  )
  let x0 = 0
  for (const s of strips) {
    const { data: from, width: sw, height: sh } = s.src
    const c = sw / 2
    for (let v = 0; v < LENGTH; v++) {
      const phi = (v / k + 0.5) / 640
      const [cos, sin] = [Math.cos(phi), Math.sin(phi)]
      for (let u = 0; u < s.width; u++) {
        const r = s.outer - u / k - 0.5
        const x = (s.side === 'left' ? c - r * cos : c + r * cos) - 0.5
        const y = c + r * sin - 0.5
        const [xi, yi] = [Math.floor(x), Math.floor(y)]
        const [fx, fy] = [x - xi, y - yi]
        const o = 4 * (v * sheet.width + x0 + (s.side === 'left' ? u : s.width - 1 - u))
        for (let ch = 0; ch < 4; ch++) {
          const at = (px, py) =>
            px < 0 || py < 0 || px >= sw || py >= sh ? 0 : from[4 * (py * sw + px) + ch]
          sheet.data[o + ch] =
            at(xi, yi) * (1 - fx) * (1 - fy) +
            at(xi + 1, yi) * fx * (1 - fy) +
            at(xi, yi + 1) * (1 - fx) * fy +
            at(xi + 1, yi + 1) * fx * fy
        }
      }
    }
    x0 += s.width
  }
  const canvas = document.createElement('canvas')
  canvas.width = sheet.width
  canvas.height = sheet.height
  canvas.getContext('2d').putImageData(sheet, 0, 0)
  return {
    url: canvas.toDataURL('image/webp', 0.86),
    widths: strips.map((s) => s.width),
  }
}

const browser = await chromium.launch({ channel: 'msedge', headless: true })
const page = await browser.newPage()
await page.goto(`${base}/prototype.html?gate=door`)
const { url, widths } = await page.evaluate(bake)
await browser.close()
await writeFile(out, Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'))
console.log(`wrote ${out.pathname}: strips ${widths.join(', ')} px wide`)
