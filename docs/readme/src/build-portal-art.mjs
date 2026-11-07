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
const stars = (w, h, count, animated = false) =>
  Array.from({ length: count }, (_, i) => {
    const x = 11 + ((i * 283 + i * i * 13) % (w - 22))
    const y = 9 + ((i * 137 + i * i * 7) % (h - 18))
    const r = i % 13 === 0 ? 1.35 : 0.55
    return `<circle cx="${x}" cy="${y}" r="${r}" fill="#d9e8ff" opacity="${i % 9 === 0 ? '.45' : '.16'}"${animated && i % 9 === 0 ? ` class="star-flare star-phase-${i % 3}"` : ''}/>`
  }).join('')
const logicDust = (w, h, count) =>
  Array.from({ length: count }, (_, i) => {
    const glyphs = ['∧', '∨', '¬', '⊕', '⇒', '0', '1']
    const x = 25 + ((i * 179 + i * i * 31) % (w - 50))
    const y = 44 + ((i * 97 + i * i * 19) % (h - 80))
    return txt(
      x,
      y,
      glyphs[i % glyphs.length],
      i % 6 ? 12 : 18,
      i % 3 ? '#7bd6ce' : '#b6a0f7',
      `class="logic-dust dust-phase-${i % 3}" opacity=".12"`,
    )
  }).join('')
// Silas is a goth hacker and mad scientist: pointed ears, impossible hair, oversized
// goggles, a crooked grin, dark lab coat, gloves and boots. Keep the silhouette bold
// enough to read inside a GitHub README image.
const sprite = () => `<g id="silas-figure">
  <ellipse cy="3" rx="31" ry="5" fill="#03050b" opacity=".72"/>
  <path d="M-13-18l-6 15 13 2 6-15M12-18l7 15-13 2-6-15" fill="#263042" stroke="${gold}" stroke-width="2.5" stroke-linejoin="round"/>
  <path d="M-22-3l17 2M22-3L5-1" stroke="${gold}" stroke-width="5" stroke-linecap="square"/>
  <path class="leg-charge" d="M11-18l8 15-13 2-6-15z" fill="${colors.lights}" opacity=".95"/>
  <path class="leg-charge" d="M22-3L5-1" fill="none" stroke="${colors.lights}" stroke-width="5" stroke-linecap="square"/>
  <path d="M-23-49l-14 27-5 19 14-7 8-23M23-49l14 27 5 19-14-7-8-23" fill="#171827" stroke="#b6a0f7" stroke-width="2"/>
  <path d="M-17-44l-12 6-6 19 10 5 9-13M17-44l12 6 6 19-10 5-9-13" fill="#222636" stroke="#b6a0f7" stroke-width="2.5" stroke-linejoin="round"/>
  <path d="M-18-45l-7 34 13-2 12 2 12-2 13 2-7-34-9-8H-9z" fill="#202232" stroke="#a99dc5" stroke-width="2.5" stroke-linejoin="round"/>
  <path d="M-11-48l11 14 11-14M0-34v21" fill="none" stroke="#b6a0f7" stroke-width="2"/>
  <path d="M-17-15l8-2m18 0 8 2M-18-36l-4 20M18-36l4 20" fill="none" stroke="#7bd6ce" stroke-width="1.4" stroke-dasharray="3 3"/>
  <path d="M-6-27h5m-5 7h5" stroke="#e46d94" stroke-width="2.5"/>
  <path d="M8-31h9v8H8z" fill="#283c49" stroke="${gold}" stroke-width="1"/><path d="M10-27h5m-3-2v4" stroke="#7bd6ce" stroke-width="1"/>
  <path d="M-31-19l-7 6 8 5 7-7M31-19l7 6-8 5-7-7" fill="#8eaf91" stroke="#345457" stroke-width="2" stroke-linejoin="round"/>
  <path d="M-20-63l-21-6 7 18 14 1M20-63l21-6-7 18-14 1" fill="#88a990" stroke="#345457" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M-22-67l7-8h30l7 8-2 21-10 8h-20l-10-8z" fill="#92b49a" stroke="#345457" stroke-width="2.5" stroke-linejoin="round"/>
  <path d="M-23-65l-3-10 10 4 5-15 7 10 8-14 5 13 11-7-2 13 8-2-6 12-10-5-6 5-8-4-7 6-5-6z" fill="#20202c" stroke="#a99dc5" stroke-width="2" stroke-linejoin="round"/>
  <path d="M-16-78l4-8 7 13M5-77l4-13 3 11M15-70l10-4" fill="none" stroke="#d8d0e7" stroke-width="2" stroke-linecap="round"/>
  <path d="M-18-62h36" stroke="#6b636b" stroke-width="3"/>
  <circle cx="-9" cy="-57" r="8" fill="#18303d" stroke="#b6a0f7" stroke-width="3"/>
  <circle cx="9" cy="-57" r="8" fill="#18303d" stroke="#b6a0f7" stroke-width="3"/>
  <path d="M-16-60l5-3M2-60l5-3" stroke="#7bd6ce" stroke-width="2"/>
  <path d="M-7-43q8 6 16-2" fill="none" stroke="#263942" stroke-width="2.3" stroke-linecap="round"/>
  <path d="M8-42l4-3" stroke="#f2e8d4" stroke-width="1.4"/>
</g>`
const binaryRain = (cx, cy, color, id) =>
  `<g clip-path="url(#portal-clip-${id})" opacity=".23">
    ${Array.from(
      { length: 5 },
      (_, col) => `<g class="binary-column binary-speed-${col % 3}">
      ${Array.from({ length: 13 }, (_, row) =>
        txt(
          cx - 64 + col * 32,
          cy - 104 + row * 18,
          (row * 7 + col * 3 + id) % 5 < 2 ? '1' : '0',
          12,
          color,
          'font-weight="700"',
        ),
      ).join('')}
    </g>`,
    ).join('')}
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
    ${binaryRain(cx, cy, color, id)}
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
  const svg = `${open(w, h, 'Silas Portals threshold: Silas speaks when portals reveal patterns, watches out automatically, and helps the owner follow house rules')}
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
      @keyframes binary-fall { from { transform: translateY(-18px) } to { transform: translateY(18px) } }
      @keyframes logic-twinkle { 0%, 65%, 100% { opacity: .08 } 70%, 78% { opacity: .34 } 74% { opacity: .15 } }
      @keyframes star-twinkle { 0%, 100% { opacity: .18 } 45% { opacity: .65 } 53% { opacity: .3 } }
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
        .binary-column { animation: binary-fall 5.5s linear infinite }
        .binary-speed-1 { animation-duration: 7s; animation-delay: -2s }
        .binary-speed-2 { animation-duration: 4.3s; animation-delay: -3s }
        .logic-dust { animation: logic-twinkle 8s ease-in-out infinite }
        .dust-phase-1 { animation-delay: -2.6s }
        .dust-phase-2 { animation-delay: -5.2s }
        .star-flare { animation: star-twinkle 5s ease-in-out infinite }
        .star-phase-1 { animation-delay: -1.7s }
        .star-phase-2 { animation-delay: -3.4s }
      }
    </style>
    <rect width="960" height="500" fill="url(#night)"/>
    ${stars(w, h, 115, true)}
    ${logicDust(w, h, 55)}
    <rect width="960" height="500" fill="url(#scan)"/>
    <path d="M186 265L25 440H347ZM480 265L317 440H643ZM774 265L611 440H935Z" fill="${colors.whoop}" opacity=".045"/>
    <path d="M186 265L25 440H347Z" fill="${colors.lights}" opacity=".055"/>
    <path d="M480 265L317 440H643Z" fill="${colors.door}" opacity=".055"/>
    <path d="M36 42h176M748 42h176M36 466h888" stroke="#7f8caa" stroke-opacity=".36"/>
    ${txt(38, 31, 'THE HUB / ORIGIN', 11, gold, 'letter-spacing="2"')}
    ${txt(922, 31, 'PORTAL COUNT: ∞', 11, gold, 'text-anchor="end" letter-spacing="2"')}
    ${txt(480, 105, 'SILAS PORTALS', 54, ink, 'text-anchor="middle" font-weight="700" letter-spacing="7"')}
    ${txt(480, 130, 'one mind  ·  worlds multiplying  ·  signals crossing the veil', 12, muted, 'text-anchor="middle"')}
    ${arch(64, 162, 244, 275, colors.lights, 'SILAS SPEAKS UP', 'PATTERNS ACROSS PORTALS', 1)}
    ${arch(358, 162, 244, 275, colors.door, 'ALWAYS ON WATCH', 'LOOKS OUT FOR YOU', 2)}
    ${arch(652, 162, 244, 275, colors.whoop, 'HOUSE RULES HOLD', 'KEEPS YOU ON TRACK', 3)}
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
    ${txt(42, 135, 'pick a passage', 10, muted)}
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

// A single fictional Telegram exchange, drawn as a phone for the READMEs.
{
  const lines = (x, y, values, fill = '#f1ecdf') =>
    `<text x="${x}" y="${y}" fill="${fill}" font-family="'Segoe UI', Arial, sans-serif" font-size="20" font-weight="500">${values.map((value, i) => `<tspan x="${x}" dy="${i ? 28 : 0}">${esc(value)}</tspan>`).join('')}</text>`
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 520 720" width="520" height="720" role="img" aria-label="Illustrated Telegram conversation: Silas notices a light left on, asks permission, and turns it off after the owner agrees">
    <title>Silas on Telegram: a fictional conversation</title>
    <defs>
      <linearGradient id="chat-night" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#0d1928"/><stop offset="1" stop-color="#14142c"/></linearGradient>
      <radialGradient id="chat-portal"><stop stop-color="#77d6cf" stop-opacity=".16"/><stop offset="1" stop-color="#77d6cf" stop-opacity="0"/></radialGradient>
      <clipPath id="screen"><rect x="44" y="24" width="432" height="672" rx="45"/></clipPath>
    </defs>
    <rect width="520" height="720" fill="#080b15"/>
    <ellipse cx="260" cy="704" rx="192" ry="9" fill="#4d5a7a" opacity=".22"/>
    <rect x="30" y="9" width="460" height="702" rx="58" fill="#07090e" stroke="#596176" stroke-width="3"/>
    <rect x="44" y="24" width="432" height="672" rx="45" fill="url(#chat-night)"/>
    <g clip-path="url(#screen)">
      <rect x="44" y="24" width="432" height="132" fill="#17212c"/>
      <rect x="210" y="36" width="100" height="26" rx="13" fill="#03050a"/>
      <text x="76" y="62" fill="#f1ecdf" font-family="'Segoe UI', Arial, sans-serif" font-size="15" font-weight="700">9:41</text>
      <path d="M402 59v-10m7 10V45m7 14V41" stroke="#f1ecdf" stroke-width="3" stroke-linecap="round"/>
      <path d="M428 49q8-8 16 0m-13 4q5-5 10 0" fill="none" stroke="#f1ecdf" stroke-width="2" stroke-linecap="round"/>
      <rect x="449" y="45" width="23" height="13" rx="3" fill="none" stroke="#f1ecdf" stroke-width="1.5"/><rect x="451" y="47" width="17" height="9" rx="1.5" fill="#f1ecdf"/>
      <path d="M88 115l-11 11 11 11" fill="none" stroke="#76bfff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="126" cy="126" r="24" fill="#2e2937" stroke="#ffd27a" stroke-width="2"/><circle cx="126" cy="126" r="19" fill="#171d2c"/><text x="126" y="134" fill="#ffd27a" text-anchor="middle" font-family="'Segoe UI', Arial, sans-serif" font-size="25" font-weight="800">S</text>
      <text x="164" y="123" fill="#f1ecdf" font-family="'Segoe UI', Arial, sans-serif" font-size="20" font-weight="700">Silas</text>
      <text x="164" y="144" fill="#91a2b9" font-family="'Segoe UI', Arial, sans-serif" font-size="13">bot</text>
      <circle cx="446" cy="112" r="2" fill="#91a2b9"/><circle cx="446" cy="121" r="2" fill="#91a2b9"/><circle cx="446" cy="130" r="2" fill="#91a2b9"/>
      <path d="M44 156h432" stroke="#354158" stroke-width="1"/>
      <circle cx="270" cy="360" r="198" fill="url(#chat-portal)"/>
      <circle cx="270" cy="360" r="171" fill="none" stroke="#77d6cf" stroke-opacity=".07" stroke-width="2" stroke-dasharray="4 12"/>
      <rect x="215" y="190" width="90" height="27" rx="13" fill="#0a1320"/><text x="260" y="208" fill="#afbed1" text-anchor="middle" font-family="'Segoe UI', Arial, sans-serif" font-size="12" font-weight="700">TODAY</text>
      <rect x="62" y="243" width="363" height="175" rx="21" fill="#1a2a3d" stroke="#334963" stroke-width="1"/>
      ${lines(82, 278, ['Hey, the basement lights have', "been on for five hours. They've", 'been keeping me up down here.', 'Want me to turn them off?'])}
      <text x="397" y="403" fill="#8da2b7" text-anchor="end" font-family="'Segoe UI', Arial, sans-serif" font-size="11">9:41</text>
      <rect x="277" y="434" width="178" height="59" rx="21" fill="#315f88"/>
      ${lines(298, 469, ['Please do.'])}
      <text x="435" y="484" fill="#a6c1db" text-anchor="end" font-family="'Segoe UI', Arial, sans-serif" font-size="10">9:42 ✓✓</text>
      <rect x="62" y="506" width="322" height="88" rx="21" fill="#1a2a3d" stroke="#334963" stroke-width="1"/>
      ${lines(82, 540, ['Done. Back to my', 'experiments.'])}
      <text x="365" y="582" fill="#8da2b7" text-anchor="end" font-family="'Segoe UI', Arial, sans-serif" font-size="11">9:42</text>
      <rect x="44" y="618" width="432" height="78" fill="#17212c"/>
      <path d="M84 660l14-18a7 7 0 0 1 11 9l-17 22a10 10 0 0 1-15-13l18-23" fill="none" stroke="#8ca8bd" stroke-width="2.4" stroke-linecap="round"/>
      <text x="133" y="663" fill="#8fa1b5" font-family="'Segoe UI', Arial, sans-serif" font-size="18">Message</text>
      <rect x="429" y="639" width="9" height="19" rx="4.5" fill="none" stroke="#8ca8bd" stroke-width="2"/><path d="M424 655a10 10 0 0 0 20 0m-10 10v8m-7 0h14" fill="none" stroke="#8ca8bd" stroke-width="2" stroke-linecap="round"/>
    </g>
  </svg>`
  writeFileSync(new URL('telegram-sample.svg', out), svg)
}

console.log('docs/readme/threshold.svg')
console.log('docs/readme/portal-screen.svg')
console.log('docs/readme/telegram-sample.svg')
