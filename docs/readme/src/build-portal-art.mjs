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
  location: '#f39acb',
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
  <path class="leg-charge" d="M11-18l8 15-13 2-6-15z" fill="${colors.lights}" opacity=".95"/>
  <path class="leg-charge" d="M22-3L5-1" fill="none" stroke="${colors.lights}" stroke-width="5" stroke-linecap="square"/>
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
  const cx = x + w / 2
  const cy = y + 135
  return `<g>
    <defs>
      <clipPath id="portal-clip-${id}"><circle cx="${cx}" cy="${cy}" r="94"/></clipPath>
      <radialGradient id="portal-well-${id}"><stop stop-color="${color}" stop-opacity=".38"/><stop offset=".38" stop-color="${color}" stop-opacity=".2"/><stop offset=".75" stop-color="#0a0e23"/><stop offset="1" stop-color="#030711"/></radialGradient>
      <linearGradient id="portal-rim-${id}" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#f6f1da"/><stop offset=".24" stop-color="${color}"/><stop offset=".57" stop-color="#354464"/><stop offset=".82" stop-color="${color}"/><stop offset="1" stop-color="#fff2d0"/></linearGradient>
    </defs>
    <rect x="${x + 4}" y="${y + 2}" width="${w - 8}" height="${h - 2}" rx="16" fill="#0b1223" stroke="#536481" stroke-opacity=".55"/>
    <path d="M${x + 18} ${y + 44}V${y + 17}h28m${w - 92} 0h28v27M${x + 18} ${y + h - 41}v24h28m${w - 92} 0h28v-24" fill="none" stroke="${color}" stroke-opacity=".62" stroke-width="2"/>
    <circle cx="${cx}" cy="${cy}" r="112" fill="none" stroke="${color}" stroke-opacity=".64" stroke-width="25" filter="url(#halo)"/>
    <circle cx="${cx}" cy="${cy}" r="105" fill="#030711" stroke="url(#portal-rim-${id})" stroke-width="12"/>
    <circle cx="${cx}" cy="${cy}" r="94" fill="url(#portal-well-${id})"/>
    <g id="portal-substance-${id}" clip-path="url(#portal-clip-${id})" opacity=".85">
      <ellipse cx="${cx}" cy="${cy + 5}" rx="74" ry="91" fill="none" stroke="${color}" stroke-width="15" stroke-opacity=".12" filter="url(#halo)"/>
      <path d="M${cx - 115} ${cy + 46}C${cx - 46} ${cy - 70} ${cx + 32} ${cy + 90} ${cx + 114} ${cy - 40}" fill="none" stroke="${color}" stroke-width="19" stroke-opacity=".21"/>
      <path d="M${cx - 120} ${cy - 24}C${cx - 32} ${cy + 99} ${cx + 17} ${cy - 89} ${cx + 120} ${cy + 34}" fill="none" stroke="#e9faff" stroke-width="3" stroke-opacity=".44" class="matter-flow"/>
      <path d="M${cx - 103} ${cy + 65}C${cx - 15} ${cy - 36} ${cx + 27} ${cy + 55} ${cx + 113} ${cy - 66}" fill="none" stroke="${color}" stroke-width="4" stroke-opacity=".72" class="matter-flow"/>
      <circle cx="${cx}" cy="${cy}" r="41" fill="none" stroke="${color}" stroke-opacity=".38" stroke-width="1.5" stroke-dasharray="3 9"/>
      <circle cx="${cx - 53}" cy="${cy - 26}" r="3" fill="#fff7d7"/><circle cx="${cx + 59}" cy="${cy + 46}" r="2.5" fill="#fff7d7"/>
    </g>
    <circle cx="${cx}" cy="${cy}" r="105" fill="none" stroke="#f3ecd8" stroke-opacity=".7" stroke-width="1.5" stroke-dasharray="1 15"/>
    <circle cx="${cx}" cy="${cy}" r="116" fill="none" stroke="${color}" stroke-opacity=".5" stroke-width="1" stroke-dasharray="19 11 2 11"/>
    <path d="M${cx - 128} ${cy}h20m216 0h20M${cx} ${cy - 128}v20m0 216v20" stroke="${color}" stroke-width="2" stroke-opacity=".75"/>
    ${txt(cx, cy - 52, `◈  0${id}  ◈`, 12, color, 'text-anchor="middle" letter-spacing="2"')}
    ${txt(cx, cy + 8, label, 19, ink, 'text-anchor="middle" font-weight="700" letter-spacing="1"')}
    ${txt(cx, cy + 32, detail, 10, ink, 'text-anchor="middle" letter-spacing=".8"')}
    ${txt(cx, y + h - 16, 'IF  ·  THEN  ·  ELSE', 10, color, 'text-anchor="middle" letter-spacing="2"')}
  </g>`
}

// The threshold: Silas runs into each portal, vanishes in its light, and emerges
// from the next with that portal's color caught in his leg.
{
  const w = 960,
    h = 500
  const svg = `${open(w, h, 'Silas Portals threshold: Silas the logic goblin races through three cinematic circular portals and carries their colors in his leg')}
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
      @keyframes leg-pigment {
        0%, 22%, 80%, 100% { fill: ${colors.lights}; stroke: ${colors.lights} }
        29%, 47% { fill: ${colors.door}; stroke: ${colors.door} }
        54%, 76% { fill: ${colors.whoop}; stroke: ${colors.whoop} }
      }
      @keyframes think { 0%, 100% { transform: translateY(0); opacity: .42 } 50% { transform: translateY(-7px); opacity: .9 } }
      @media (prefers-reduced-motion: no-preference) {
        #silas-run { animation: roam 24s ease-in-out infinite }
        #silas-figure { animation: step .38s ease-in-out infinite }
        #silas-aura { animation: wake-silas 24s ease-in-out infinite }
        .leg-charge { animation: leg-pigment 24s steps(1, end) infinite }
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
    <path d="M186 265L25 440H347ZM480 265L317 440H643ZM774 265L611 440H935Z" fill="${colors.whoop}" opacity=".045"/>
    <path d="M186 265L25 440H347Z" fill="${colors.lights}" opacity=".055"/>
    <path d="M480 265L317 440H643Z" fill="${colors.door}" opacity=".055"/>
    <path d="M36 42h176M748 42h176M36 466h888" stroke="#7f8caa" stroke-opacity=".36"/>
    ${txt(38, 31, 'THE HUB / ORIGIN', 11, gold, 'letter-spacing="2"')}
    ${txt(922, 31, 'PORTAL COUNT: ∞', 11, gold, 'text-anchor="end" letter-spacing="2"')}
    ${txt(480, 105, 'SILAS PORTALS', 54, ink, 'text-anchor="middle" font-weight="700" letter-spacing="7"')}
    ${txt(480, 130, 'one mind  ·  worlds multiplying  ·  signals crossing the veil', 12, muted, 'text-anchor="middle"')}
    ${arch(64, 162, 244, 275, colors.lights, 'LIGHTS', 'ROOMS / SCENES / COLOR', 1)}
    ${arch(358, 162, 244, 275, colors.door, 'FRONT DOOR', 'LIVE VIEW / EVENTS', 2)}
    ${arch(652, 162, 244, 275, colors.whoop, 'WHOOP', 'SLEEP / RECOVERY', 3)}
    <path d="M38 440h884" stroke="${gold}" stroke-opacity=".42" stroke-dasharray="2 5"/>
    <g id="silas-run" transform="translate(166 437)">
      <ellipse id="silas-aura" cx="0" cy="-39" rx="43" ry="50" fill="none" stroke="${gold}" stroke-width="7" opacity=".18" filter="url(#halo)"/>
      <path d="M-73-6C-47-26-38-11-20-18M-70-1C-48-14-38-4-18-10" fill="none" stroke="${gold}" stroke-width="2" stroke-opacity=".62" stroke-dasharray="3 6"/>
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
    ${txt(922, 483, 'THE NEXT PORTAL IS ALREADY FORMING  →', 10, muted, 'text-anchor="end" letter-spacing=".5"')}
  </svg>`
  writeFileSync(new URL('threshold.svg', out), svg)
}

// An illustrated look at the factory: signals from portals meet and become a move.
{
  const w = 960,
    h = 600
  const nav = [
    ['LOCATION', colors.location],
    ['LIGHTS', colors.lights],
    ['WHOOP', colors.whoop],
    ['FRONT DOOR', colors.door],
    ['MEAL PLAN', colors.meal],
    ['WEIGHT', colors.weight],
    ['PHYSIQUE', colors.physique],
    ['USAGE', colors.usage],
  ]
    .map(([name, color], i) => {
      const y = 171 + i * 46
      return `<g><rect x="38" y="${y - 25}" width="186" height="38" rx="7" fill="${i === 0 ? '#2d2530' : '#101725'}" stroke="${i === 0 ? color : '#263247'}" stroke-opacity="${i === 0 ? '.7' : '.5'}"/>
      <path d="M50 ${y + 3}v-13a8 8 0 0 1 16 0v13" fill="none" stroke="${color}" stroke-width="1.5"/>
      ${txt(77, y, name, 13, i === 0 ? ink : muted, 'font-weight="700"')}
    </g>`
    })
    .join('')
  const svg = `${open(w, h, 'Illustrated Silas Portals hub: Location and WHOOP signals cross into a Lights response while Silas plots in his factory')}
    <rect width="960" height="600" fill="url(#night)"/>
    ${stars(w, h, 75)}
    <rect x="15" y="15" width="930" height="570" rx="16" fill="#0b101d" stroke="#40506a" stroke-opacity=".55"/>
    <rect x="15" y="15" width="930" height="49" rx="16" fill="#151d2d"/>
    <path d="M15 64h930" stroke="#40506a" stroke-opacity=".65"/>
    <path d="M42 48V34A12 12 0 0 1 66 34v14" fill="none" stroke="${gold}" stroke-width="2.2"/>
    ${txt(81, 46, 'SILAS PORTALS', 17, ink, 'font-weight="700" letter-spacing="1"')}
    ${txt(911, 45, 'THE HUB  /  MORE FORMING', 11, muted, 'text-anchor="end" letter-spacing="1"')}
    <rect x="26" y="76" width="210" height="493" rx="12" fill="#0e1523" stroke="#29384d"/>
    ${txt(42, 113, 'PORTAL INDEX', 12, gold, 'font-weight="700" letter-spacing="1.5"')}
    ${txt(42, 135, 'the first eight circles', 10, muted)}
    ${nav}
    <rect x="251" y="76" width="449" height="493" rx="12" fill="#0e1522" stroke="#344258"/>
    ${txt(271, 109, 'THE CROSSING / TONIGHT', 13, gold, 'font-weight="700" letter-spacing="1"')}
    ${txt(680, 109, 'IF  →  THEN', 10, muted, 'text-anchor="end"')}
    <path d="M271 125h409" stroke="#344258"/>
    ${txt(475, 157, 'THE VEIL THINS BETWEEN SIGNALS', 13, ink, 'text-anchor="middle" letter-spacing="1"')}
    <path d="M367 270Q376 346 475 369M583 270Q572 346 475 369" fill="none" stroke="#aab8dc" stroke-opacity=".65" stroke-width="2.5" stroke-dasharray="6 8"/>
    <path d="M367 270Q376 346 475 369" fill="none" stroke="${colors.location}" stroke-opacity=".55" stroke-width="10" filter="url(#halo)"/>
    <path d="M583 270Q572 346 475 369" fill="none" stroke="${colors.whoop}" stroke-opacity=".55" stroke-width="10" filter="url(#halo)"/>
    <circle cx="367" cy="233" r="61" fill="#100d1d" stroke="${colors.location}" stroke-opacity=".55" stroke-width="13" filter="url(#halo)"/>
    <circle cx="367" cy="233" r="55" fill="#211627" stroke="${colors.location}" stroke-width="5"/>
    <circle cx="583" cy="233" r="61" fill="#100d1d" stroke="${colors.whoop}" stroke-opacity=".55" stroke-width="13" filter="url(#halo)"/>
    <circle cx="583" cy="233" r="55" fill="#1c1930" stroke="${colors.whoop}" stroke-width="5"/>
    ${txt(367, 228, 'LOCATION', 12, ink, 'text-anchor="middle" font-weight="700"')}
    ${txt(367, 249, 'AWAY', 11, colors.location, 'text-anchor="middle"')}
    ${txt(583, 228, 'WHOOP', 12, ink, 'text-anchor="middle" font-weight="700"')}
    ${txt(583, 249, 'NEEDS SLEEP', 10, colors.whoop, 'text-anchor="middle"')}
    <circle cx="475" cy="392" r="78" fill="${colors.lights}" opacity=".21" filter="url(#halo)"/>
    <circle cx="475" cy="392" r="67" fill="#101b36" stroke="#72b9ff" stroke-width="7"/>
    <circle cx="475" cy="392" r="57" fill="none" stroke="${colors.lights}" stroke-opacity=".65" stroke-width="1.5" stroke-dasharray="3 7"/>
    ${txt(475, 386, 'LIGHTS', 19, ink, 'text-anchor="middle" font-weight="700" letter-spacing="2"')}
    ${txt(475, 410, 'BLUE / OFF', 12, '#87c4ff', 'text-anchor="middle" letter-spacing="1"')}
    ${txt(475, 506, 'ONE MIND MAKES THE CONNECTION', 12, muted, 'text-anchor="middle" letter-spacing="1"')}
    <g transform="translate(638 537)">${sprite()}</g>
    <rect x="715" y="76" width="219" height="493" rx="12" fill="#0e1523" stroke="#29384d"/>
    ${txt(734, 111, 'SILAS', 14, gold, 'font-weight="700" letter-spacing="1"')}
    ${txt(734, 133, 'the logic goblin at work', 10, muted)}
    <path d="M734 149h181" stroke="#344258"/>
    ${txt(734, 181, 'THE SIGNALS', 10, colors.usage, 'font-weight="700"')}
    <rect x="734" y="191" width="181" height="94" rx="9" fill="#1a2c40"/>
    ${txt(747, 216, 'Location: away.', 12, ink)}
    ${txt(747, 238, 'WHOOP: sleep debt.', 12, ink)}
    ${txt(747, 264, 'Two circles. One move.', 11, colors.location, 'font-weight="700"')}
    ${txt(734, 312, 'SILAS', 10, gold, 'font-weight="700"')}
    <rect x="734" y="322" width="181" height="89" rx="9" fill="#292435"/>
    ${txt(747, 347, 'Away? Lights off.', 12, ink)}
    ${txt(747, 369, 'Home for sleep?', 12, ink)}
    ${txt(747, 391, 'Bedroom blue.', 12, '#87c4ff', 'font-weight="700"')}
    <path d="M734 426h181" stroke="#344258"/>
    ${txt(734, 452, 'DOORS INTO THE HUB', 10, muted, 'letter-spacing=".7"')}
    ${txt(734, 481, 'desktop  /  hub window', 11, ink)}
    ${txt(734, 504, 'Telegram', 11, ink)}
    ${txt(734, 542, '→  another portal forms', 11, gold)}
  </svg>`
  writeFileSync(new URL('portal-screen.svg', out), svg)
}

console.log('docs/readme/threshold.svg')
console.log('docs/readme/portal-screen.svg')
