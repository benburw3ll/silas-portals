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
// Silas is a mad scientist gremlin: pointed ears, impossible hair, oversized
// goggles, a crooked grin, lab coat, gloves and boots. Keep the silhouette bold
// enough to read inside a GitHub README image.
const sprite = () => `<g id="silas-figure">
  <ellipse cy="3" rx="31" ry="5" fill="#03050b" opacity=".72"/>
  <path d="M-13-18l-6 15 13 2 6-15M12-18l7 15-13 2-6-15" fill="#263042" stroke="${gold}" stroke-width="2.5" stroke-linejoin="round"/>
  <path d="M-22-3l17 2M22-3L5-1" stroke="${gold}" stroke-width="5" stroke-linecap="square"/>
  <path d="M-17-44l-12 6-6 19 10 5 9-13M17-44l12 6 6 19-10 5-9-13" fill="#efe3cf" stroke="#41414a" stroke-width="2.5" stroke-linejoin="round"/>
  <path d="M-18-45l-7 34 13-2 12 2 12-2 13 2-7-34-9-8H-9z" fill="#efe3cf" stroke="#555160" stroke-width="2.5" stroke-linejoin="round"/>
  <path d="M-11-48l11 14 11-14M0-34v21" fill="none" stroke="#736d74" stroke-width="2"/>
  <path d="M-6-27h5m-5 7h5" stroke="#d35668" stroke-width="2.5"/>
  <path d="M8-31h9v8H8z" fill="#283c49" stroke="${gold}" stroke-width="1"/><path d="M10-27h5m-3-2v4" stroke="#7bd6ce" stroke-width="1"/>
  <path d="M-31-19l-7 6 8 5 7-7M31-19l7 6-8 5-7-7" fill="#8eaf91" stroke="#345457" stroke-width="2" stroke-linejoin="round"/>
  <path d="M-20-63l-21-6 7 18 14 1M20-63l21-6-7 18-14 1" fill="#88a990" stroke="#345457" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M-22-67l7-8h30l7 8-2 21-10 8h-20l-10-8z" fill="#92b49a" stroke="#345457" stroke-width="2.5" stroke-linejoin="round"/>
  <path d="M-23-65l-3-10 10 4 5-15 7 10 8-14 5 13 11-7-2 13 8-2-6 12-10-5-6 5-8-4-7 6-5-6z" fill="#e4dfd5" stroke="#6d6a76" stroke-width="2" stroke-linejoin="round"/>
  <path d="M-18-62h36" stroke="#6b636b" stroke-width="3"/>
  <circle cx="-9" cy="-57" r="8" fill="#18303d" stroke="${gold}" stroke-width="3"/>
  <circle cx="9" cy="-57" r="8" fill="#18303d" stroke="${gold}" stroke-width="3"/>
  <path d="M-16-60l5-3M2-60l5-3" stroke="#7bd6ce" stroke-width="2"/>
  <path d="M-7-43q8 6 16-2" fill="none" stroke="#263942" stroke-width="2.3" stroke-linecap="round"/>
  <path d="M8-42l4-3" stroke="#f2e8d4" stroke-width="1.4"/>
</g>`
const arch = (x, y, w, h, color, label, detail, id) => {
  const d = `M${x} ${y + h}V${y + 96}C${x} ${y - 30} ${x + w} ${y - 30} ${x + w} ${y + 96}V${y + h}`
  const inner = `M${x + 17} ${y + h}V${y + 101}C${x + 17} ${y + 4} ${x + w - 17} ${y + 4} ${x + w - 17} ${y + 101}V${y + h}`
  return `<g>
    <defs>
      <clipPath id="portal-clip-${id}"><path d="${d}V${y + h}Z"/></clipPath>
      <radialGradient id="portal-well-${id}" cx="50%" cy="80%" r="75%"><stop stop-color="${color}" stop-opacity=".25"/><stop offset=".55" stop-color="${color}" stop-opacity=".08"/><stop offset="1" stop-color="#0a1020" stop-opacity="0"/></radialGradient>
    </defs>
    <path d="${d}" fill="none" stroke="${color}" stroke-opacity=".28" stroke-width="19" filter="url(#halo)"/>
    <path d="${d}" fill="#0d1425" fill-opacity=".95"/>
    <g id="portal-substance-${id}" clip-path="url(#portal-clip-${id})" opacity=".48">
      <rect x="${x}" y="${y}" width="${w}" height="${h}" fill="url(#portal-well-${id})"/>
      <path d="M${x + 21} ${y + h - 38}C${x + 80} ${y + h - 95} ${x + w - 85} ${y + h + 5} ${x + w - 20} ${y + h - 80}" fill="none" stroke="${color}" stroke-width="4" stroke-opacity=".5" class="matter-flow"/>
      <path d="M${x + 14} ${y + h - 117}C${x + 92} ${y + h - 28} ${x + w - 76} ${y + h - 165} ${x + w - 12} ${y + h - 57}" fill="none" stroke="${color}" stroke-width="2" stroke-opacity=".38" class="matter-flow"/>
      <path d="M${x + 37} ${y + h - 21}l12-12 9 9m${w - 121}-58l11-11 10 10m-64-39l8-8 7 7" fill="none" stroke="${color}" stroke-opacity=".65" stroke-width="2"/>
      <circle cx="${x + 60}" cy="${y + h - 110}" r="2.5" fill="${color}"/><circle cx="${x + w - 59}" cy="${y + h - 49}" r="3" fill="${color}"/>
    </g>
    <path d="${d}" fill="none" stroke="${color}" stroke-width="2.1"/>
    <path d="${inner}" fill="none" stroke="${color}" stroke-opacity=".5" stroke-width="1" stroke-dasharray="4 7"/>
    ${txt(x + w / 2, y + 103, `· · ·  0${id}  · · ·`, 10, color, 'text-anchor="middle" letter-spacing="2"')}
    ${txt(x + w / 2, y + 146, label, 19, ink, 'text-anchor="middle" font-weight="700" letter-spacing="1"')}
    ${txt(x + w / 2, y + 175, detail, 11, muted, 'text-anchor="middle"')}
    ${txt(x + w / 2, y + 217, '╱  0 1 0 1  ╲', 12, color, 'text-anchor="middle" opacity=".48"')}
  </g>`
}

// The threshold: Silas runs into each portal, vanishes in its light, and emerges
// from the next. Matter brightens in the portal he is crossing.
{
  const w = 960,
    h = 500
  const svg = `${open(w, h, 'Silas Portals threshold: three luminous portals for Lights, Front Door and WHOOP, with Silas the mad scientist gremlin moving between them')}
    <style>
      @keyframes roam {
        0%, 6%, 100% { transform: translate(166px, 437px) scale(1); opacity: 1 }
        15% { transform: translate(258px, 437px) scale(1); opacity: 1 }
        19% { transform: translate(270px, 437px) scale(.16); opacity: 0 }
        25% { transform: translate(394px, 437px) scale(.16); opacity: 0 }
        29% { transform: translate(404px, 437px) scale(1); opacity: 1 }
        40% { transform: translate(528px, 437px) scale(1); opacity: 1 }
        44% { transform: translate(541px, 437px) scale(.16); opacity: 0 }
        50% { transform: translate(689px, 437px) scale(.16); opacity: 0 }
        54% { transform: translate(699px, 437px) scale(1); opacity: 1 }
        66% { transform: translate(810px, 437px) scale(1); opacity: 1 }
        70% { transform: translate(824px, 437px) scale(.16); opacity: 0 }
        76% { transform: translate(166px, 437px) scale(.16); opacity: 0 }
        80% { transform: translate(166px, 437px) scale(1); opacity: 1 }
      }
      @keyframes step { 0%, 100% { transform: translateY(0) } 50% { transform: translateY(-3px) } }
      @keyframes stream { from { stroke-dashoffset: 0 } to { stroke-dashoffset: -88 } }
      @keyframes wake-one { 0%, 19%, 80%, 100% { opacity: .9 } 29%, 70% { opacity: .25 } }
      @keyframes wake-two { 0%, 25%, 52%, 100% { opacity: .22 } 29%, 44% { opacity: .95 } }
      @keyframes wake-three { 0%, 50%, 76%, 100% { opacity: .22 } 54%, 70% { opacity: .95 } }
      @keyframes wake-silas { 0%, 13%, 22%, 38%, 47%, 64%, 73%, 100% { opacity: .18 } 18%, 43%, 69% { opacity: .9 } }
      @keyframes think { 0%, 100% { transform: translateY(0); opacity: .42 } 50% { transform: translateY(-7px); opacity: .9 } }
      @media (prefers-reduced-motion: no-preference) {
        #silas-run { animation: roam 24s ease-in-out infinite }
        #silas-figure { animation: step .38s ease-in-out infinite }
        #silas-aura { animation: wake-silas 24s ease-in-out infinite }
        #logic-trail { animation: think 1.9s ease-in-out infinite }
        #portal-substance-1 { animation: wake-one 24s ease-in-out infinite }
        #portal-substance-2 { animation: wake-two 24s ease-in-out infinite }
        #portal-substance-3 { animation: wake-three 24s ease-in-out infinite }
        .matter-flow { stroke-dasharray: 9 8; animation: stream 4s linear infinite }
      }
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
    <g id="silas-run" transform="translate(166 437)">
      <ellipse id="silas-aura" cx="0" cy="-39" rx="43" ry="50" fill="none" stroke="${gold}" stroke-width="7" opacity=".18" filter="url(#halo)"/>
      <g id="logic-trail" opacity=".5">
        <path d="M-68-56h19v15h11M38-38h12v-17h15" fill="none" stroke="#7bc9cf" stroke-width="1.6"/>
        <circle cx="-68" cy="-56" r="3" fill="${gold}"/><circle cx="65" cy="-55" r="3" fill="${gold}"/>
        ${txt(-71, -69, '0 1', 9, gold, 'letter-spacing="2"')}
        ${txt(42, -68, 'IF', 10, gold, 'font-weight="700"')}
        ${txt(-65, -19, '∧', 15, '#7bc9cf')}
        ${txt(46, -19, 'THEN', 9, '#7bc9cf', 'font-weight="700"')}
      </g>
      ${sprite()}
      ${txt(43, -80, 'SILAS', 10, gold, 'font-weight="700" letter-spacing="1"')}
    </g>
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
  const svg = `${open(w, h, 'Silas Portals illustrated hub screen: eight portal destinations, a Lights room, the gremlin scientist Silas and his conversation')}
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
