// Build the self-contained, illustrated README scenes. No runtime UI or personal data.
// Run: node docs/readme/src/build-portal-art.mjs
import { writeFileSync } from 'node:fs'

const out = new URL('../', import.meta.url)
const mono = "'Cascadia Code', Consolas, 'Liberation Mono', monospace"
const ink = '#f1ecdf'
const muted = '#9ca5b3'
const gold = '#ffd27a'
const colors = {
  lights: '#f6bc79',
  door: '#77d6cf',
  whoop: '#b6a0f7',
  meal: '#a6d898',
  usage: '#91baff',
  gratitude: '#ed9bbd',
  weight: '#9bd7a6',
  physique: '#eaa9a0',
}
const esc = (value) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const txt = (x, y, value, size = 14, fill = ink, extra = '') =>
  `<text x="${x}" y="${y}" fill="${fill}" font-size="${size}" ${extra}>${esc(value)}</text>`
const open = (
  w,
  h,
  title,
  extraDefs = '',
) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${esc(title)}" font-family="${mono}">
  <title>${esc(title)}</title>
  <defs>
    <radialGradient id="night"><stop stop-color="#182137"/><stop offset=".55" stop-color="#0b1122"/><stop offset="1" stop-color="#070a14"/></radialGradient>
    <linearGradient id="glass" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#182438"/><stop offset="1" stop-color="#0a0f1c"/></linearGradient>
    <filter id="halo" x="-70%" y="-70%" width="240%" height="240%"><feGaussianBlur stdDeviation="11"/></filter>
    <pattern id="scan" width="4" height="4" patternUnits="userSpaceOnUse"><path d="M0 3.5H4" stroke="#fff" stroke-opacity=".027"/></pattern>
${extraDefs ? `    ${extraDefs}\n` : ''}  </defs>`
const stars = (w, h, count) =>
  Array.from({ length: count }, (_, i) => {
    const x = 11 + ((i * 283 + i * i * 13) % (w - 22))
    const y = 9 + ((i * 137 + i * i * 7) % (h - 18))
    const r = i % 13 === 0 ? 1.35 : 0.55
    return `<circle cx="${x}" cy="${y}" r="${r}" fill="#d9e8ff" opacity="${i % 9 === 0 ? '.45' : '.16'}"/>`
  }).join('')
const sprite = () => `<g id="silas-figure">
  <ellipse cx="0" cy="2" rx="17" ry="4" fill="#05070b" opacity=".6"/>
  <path d="M-15-8v-26a15 15 0 0 1 30 0v26" fill="#3e2c27" stroke="${gold}" stroke-width="2.5"/>
  <path d="M-9-12v-22a9 9 0 0 1 18 0v22z" fill="#121624"/>
  <circle cx="-4" cy="-27" r="1.6" fill="${gold}"/><circle cx="4" cy="-27" r="1.6" fill="${gold}"/>
  <path d="M-15-9l-5 7m35-7l5 7M-7-8l-4 10m18-10l4 10" fill="none" stroke="${gold}" stroke-width="2.6" stroke-linecap="round"/>
  <path d="M-5-17h10" stroke="${gold}" stroke-opacity=".42"/>
</g>`
const arch = (x, y, w, h, color, label, detail, id) => {
  const d = `M${x} ${y + h}V${y + 96}C${x} ${y - 30} ${x + w} ${y - 30} ${x + w} ${y + 96}V${y + h}`
  const inner = `M${x + 17} ${y + h}V${y + 101}C${x + 17} ${y + 4} ${x + w - 17} ${y + 4} ${x + w - 17} ${y + 101}V${y + h}`
  return `<g>
    <path d="${d}" fill="none" stroke="${color}" stroke-opacity=".28" stroke-width="19" filter="url(#halo)"/>
    <path d="${d}" fill="#0d1425" fill-opacity=".88" stroke="${color}" stroke-width="2.1"/>
    <path d="${inner}" fill="none" stroke="${color}" stroke-opacity=".5" stroke-width="1" stroke-dasharray="4 7"/>
    ${txt(x + w / 2, y + 103, `· · ·  0${id}  · · ·`, 10, color, 'text-anchor="middle" letter-spacing="2"')}
    ${txt(x + w / 2, y + 146, label, 19, ink, 'text-anchor="middle" font-weight="700" letter-spacing="1"')}
    ${txt(x + w / 2, y + 175, detail, 11, muted, 'text-anchor="middle"')}
    ${txt(x + w / 2, y + 217, '╱  0 1 0 1  ╲', 12, color, 'text-anchor="middle" opacity=".48"')}
  </g>`
}

// The threshold: three real portals and Silas moving along their shared floor.
{
  const w = 960,
    h = 500
  const svg = `${open(w, h, 'Silas Portals threshold: three luminous portals for Lights, Front Door and WHOOP, with Silas walking between them')}
    <style>
      @keyframes roam { 0%, 7%, 100% { transform: translate(166px, 432px) } 32%, 39% { transform: translate(471px, 432px) } 64%, 72% { transform: translate(766px, 432px) } }
      @keyframes step { 0%, 100% { transform: translateY(0) } 50% { transform: translateY(-3px) } }
      @media (prefers-reduced-motion: no-preference) { #silas-run { animation: roam 16s ease-in-out infinite } #silas-figure { animation: step .45s ease-in-out infinite } }
    </style>
    <rect width="960" height="500" fill="url(#night)"/>
    ${stars(w, h, 115)}
    <rect width="960" height="500" fill="url(#scan)"/>
    <path d="M38 41h190M732 41h190M38 466h884" stroke="#7f8caa" stroke-opacity=".3"/>
    ${txt(38, 31, 'THE HUB / 001', 11, gold, 'letter-spacing="2"')}
    ${txt(922, 31, '08 PORTALS', 11, gold, 'text-anchor="end" letter-spacing="2"')}
    ${txt(480, 105, 'SILAS PORTALS', 54, ink, 'text-anchor="middle" font-weight="700" letter-spacing="7"')}
    ${txt(480, 130, 'one mind  ·  many rooms  ·  every door leads to the same hub', 12, muted, 'text-anchor="middle"')}
    ${arch(64, 162, 244, 275, colors.lights, 'LIGHTS', 'ROOMS / SCENES / COLOR', 1)}
    ${arch(358, 162, 244, 275, colors.door, 'FRONT DOOR', 'LIVE VIEW / EVENTS', 2)}
    ${arch(652, 162, 244, 275, colors.whoop, 'WHOOP', 'SLEEP / RECOVERY', 3)}
    <path d="M38 440h884" stroke="${gold}" stroke-opacity=".42" stroke-dasharray="2 5"/>
    <g id="silas-run" transform="translate(166 432)">${sprite()}${txt(24, -13, 'SILAS', 10, gold, 'font-weight="700" letter-spacing="1"')}</g>
    ${txt(922, 483, 'THE OTHER FIVE ARE JUST AROUND THE CORNER  →', 10, muted, 'text-anchor="end" letter-spacing=".5"')}
  </svg>`
  writeFileSync(new URL('threshold.svg', out), svg)
}

// A compact, original interface scene: portal navigation, one live room, and Silas beside it.
{
  const w = 960,
    h = 600
  const nav = [
    ['LIGHTS', colors.lights],
    ['FRONT DOOR', colors.door],
    ['MEAL PLAN', colors.meal],
    ['USAGE', colors.usage],
    ['GRATITUDE', colors.gratitude],
    ['WEIGHT', colors.weight],
    ['WHOOP', colors.whoop],
    ['PHYSIQUE', colors.physique],
  ]
    .map(([name, color], i) => {
      const y = 171 + i * 46
      return `<g><rect x="38" y="${y - 25}" width="186" height="38" rx="7" fill="${i === 0 ? '#2d2530' : '#101725'}" stroke="${i === 0 ? color : '#263247'}" stroke-opacity="${i === 0 ? '.7' : '.5'}"/>
      <path d="M50 ${y + 3}v-13a8 8 0 0 1 16 0v13" fill="none" stroke="${color}" stroke-width="1.5"/>
      ${txt(77, y, name, 13, i === 0 ? ink : muted, 'font-weight="700"')}
    </g>`
    })
    .join('')
  const svg = `${open(w, h, 'Silas Portals illustrated hub screen: eight portal destinations, a Lights room and a Silas conversation')}
    <rect width="960" height="600" fill="url(#night)"/>
    ${stars(w, h, 75)}
    <rect x="15" y="15" width="930" height="570" rx="16" fill="#0b101d" stroke="#40506a" stroke-opacity=".55"/>
    <rect x="15" y="15" width="930" height="49" rx="16" fill="#151d2d"/>
    <path d="M15 64h930" stroke="#40506a" stroke-opacity=".65"/>
    <path d="M42 48V34A12 12 0 0 1 66 34v14" fill="none" stroke="${gold}" stroke-width="2.2"/>
    ${txt(81, 46, 'SILAS PORTALS', 17, ink, 'font-weight="700" letter-spacing="1"')}
    ${txt(911, 45, 'THE HUB  /  08 OPEN', 11, muted, 'text-anchor="end" letter-spacing="1"')}
    <rect x="26" y="76" width="210" height="493" rx="12" fill="#0e1523" stroke="#29384d"/>
    ${txt(42, 113, 'PORTAL INDEX', 12, gold, 'font-weight="700" letter-spacing="1.5"')}
    ${txt(42, 135, 'choose a room to enter', 10, muted)}
    ${nav}
    <rect x="251" y="76" width="449" height="493" rx="12" fill="#0e1522" stroke="#344258"/>
    ${txt(271, 109, '01 / LIGHTS', 13, colors.lights, 'font-weight="700" letter-spacing="1"')}
    ${txt(680, 109, 'ROOMS  /  SCENES', 10, muted, 'text-anchor="end"')}
    <path d="M291 431V244C291 153 660 153 660 244v187" fill="#221a20" stroke="${colors.lights}" stroke-opacity=".17" stroke-width="20" filter="url(#halo)"/>
    <path d="M291 431V244C291 153 660 153 660 244v187" fill="#171827" stroke="${colors.lights}" stroke-width="2"/>
    <path d="M307 431V252C307 179 644 179 644 252v179" fill="none" stroke="${colors.lights}" stroke-opacity=".43" stroke-dasharray="5 7"/>
    <circle cx="475" cy="274" r="56" fill="${colors.lights}" opacity=".21" filter="url(#halo)"/>
    <circle cx="475" cy="274" r="39" fill="#f8c581" opacity=".25"/>
    <circle cx="475" cy="274" r="27" fill="#ffdca2"/>
    ${txt(475, 349, 'LIVING ROOM', 19, ink, 'text-anchor="middle" font-weight="700" letter-spacing="2"')}
    ${txt(475, 373, 'WARM AMBER  ·  35%', 12, colors.lights, 'text-anchor="middle"')}
    <rect x="328" y="403" width="294" height="7" rx="3.5" fill="#3c3d4c"/><rect x="328" y="403" width="103" height="7" rx="3.5" fill="${colors.lights}"/>
    <circle cx="431" cy="406.5" r="7" fill="#ffe0a7"/>
    ${txt(278, 472, 'SCENES', 11, muted, 'letter-spacing="1"')}
    <rect x="278" y="486" width="86" height="34" rx="17" fill="#514135" stroke="${colors.lights}"/>
    ${txt(321, 508, 'COZY', 11, ink, 'text-anchor="middle" font-weight="700"')}
    <rect x="376" y="486" width="89" height="34" rx="17" fill="#1b2734" stroke="#47607a"/>
    ${txt(420, 508, 'FOCUS', 11, muted, 'text-anchor="middle"')}
    <rect x="477" y="486" width="89" height="34" rx="17" fill="#1b2734" stroke="#47607a"/>
    ${txt(521, 508, 'NIGHT', 11, muted, 'text-anchor="middle"')}
    <g transform="translate(638 537)">${sprite()}</g>
    <rect x="715" y="76" width="219" height="493" rx="12" fill="#0e1523" stroke="#29384d"/>
    ${txt(734, 111, 'SILAS', 14, gold, 'font-weight="700" letter-spacing="1"')}
    ${txt(734, 133, 'the same mind in every portal', 10, muted)}
    <path d="M734 149h181" stroke="#344258"/>
    ${txt(734, 181, 'YOU', 10, colors.usage, 'font-weight="700"')}
    <rect x="734" y="191" width="181" height="67" rx="9" fill="#1a2c40"/>
    ${txt(747, 216, 'make the living room', 12, ink)}
    ${txt(747, 236, 'cozy', 12, ink)}
    ${txt(734, 291, 'SILAS', 10, gold, 'font-weight="700"')}
    <rect x="734" y="301" width="181" height="89" rx="9" fill="#292435"/>
    ${txt(747, 326, 'Warm amber. Living', 12, ink)}
    ${txt(747, 346, 'room at 35%.', 12, ink)}
    ${txt(747, 371, 'Done.', 12, colors.lights, 'font-weight="700"')}
    <path d="M734 426h181" stroke="#344258"/>
    ${txt(734, 452, 'DOORS INTO THE HUB', 10, muted, 'letter-spacing=".7"')}
    ${txt(734, 481, 'desktop  /  hub window', 11, ink)}
    ${txt(734, 504, 'Telegram', 11, ink)}
    ${txt(734, 542, '→  keep exploring', 11, gold)}
  </svg>`
  writeFileSync(new URL('portal-screen.svg', out), svg)
}

console.log('docs/readme/threshold.svg')
console.log('docs/readme/portal-screen.svg')
