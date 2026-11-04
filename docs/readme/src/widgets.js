/* global window */
// The fake widgets for the README mockups, as HTML strings. Every value here is made up:
// no real readings, names or data. The pages call window.WB.<widget>() and place the result.
;(function () {
  'use strict'

  const PIN =
    '<svg class="pin" viewBox="0 0 16 16" fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10 1.8 14.2 6l-2.1.8-2.6 2.6.3 3.4-1 1-2.6-2.6L3 14.4M5.2 8.6 2.6 6l1-1 3.4.3 2.6-2.6Z"/></svg>'

  /** A seeded random generator, so the charts come out the same on every render. */
  function seeded(seed) {
    let a = seed
    return () => {
      a = (a + 0x6d2b79f5) | 0
      let t = Math.imul(a ^ (a >>> 15), 1 | a)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }

  function frame(opts, body) {
    const { title, subtitle, family = 'glass', width = 330, aside = '' } = opts
    return `<div class="wb ${family}" style="width:${width}px">
      <div class="hd"><div class="titles"><h3>${title}</h3><p>${subtitle}</p></div>${aside}${PIN}</div>
      ${body}
    </div>`
  }

  function card(title, body, opts = {}) {
    const dot = opts.dot ? `<span class="dot" style="background:${opts.dot}"></span>` : ''
    const aside = opts.aside ? `<span class="aside">${opts.aside}</span>` : ''
    const head = title ? `<div class="ch">${dot}${title}${aside}</div>` : ''
    return `<div class="card"${opts.style ? ` style="${opts.style}"` : ''}>${head}${body}</div>`
  }

  function bar(label, pct, tone, meta) {
    return `<div class="bar">
      <div class="row"><span class="label">${label}</span><span class="value">${pct}% left</span></div>
      <div class="track"><div class="fill ${tone}" style="width:${pct}%"></div></div>
      <div class="meta">${meta}</div>
    </div>`
  }

  const toggle = (on) => `<span class="tg${on ? ' on' : ''}"><i></i></span>`
  const slider = (pct) => `<div class="sl"><div style="width:${pct}%"></div></div>`
  const orb = (color, on) =>
    on
      ? `<span class="orb" style="background:radial-gradient(circle at 40% 35%, #fff 0, ${color} 38%, ${color}55 70%, transparent 72%);box-shadow:0 0 18px ${color}88"></span>`
      : '<span class="orb" style="background:rgb(255 255 255 / 0.08);border:1px solid rgb(255 255 255 / 0.12)"></span>'

  // ---------- Hue ----------

  function hue() {
    const rooms = [
      { name: 'Living room', meta: 'Warm amber · on 47m', color: '#ffb35c', pct: 25, on: true },
      {
        name: 'Office',
        meta: 'Bright white · on 3h 10m',
        cls: 'warn',
        color: '#e4ecff',
        pct: 80,
        on: true,
      },
      {
        name: 'Porch',
        meta: '✨ Turned on for the doorbell',
        cls: 'gold',
        color: '#ffd27a',
        pct: 100,
        on: true,
      },
      { name: 'Bedroom', meta: 'Off since 7:40 AM', color: '#999', pct: 0, on: false },
    ]
    const list = rooms
      .map(
        (r) => `<div class="room${r.on ? '' : ' off'}">
          ${orb(r.color, r.on)}
          <div><div class="name">${r.name}</div><div class="meta ${r.cls || ''}">${r.meta}</div></div>
          ${toggle(r.on)}
          ${r.on ? slider(r.pct) : ''}
        </div>`,
      )
      .join('')
    return frame(
      { title: 'Lights', subtitle: 'Hue · 3 of 4 rooms on' },
      card('', list) +
        card(
          'Scenes',
          `<div class="scenes"><span class="chip">🌅 Relax</span><span class="chip">💻 Focus</span><span class="chip gold">🎬 Movie</span><span class="chip">🌙 Night</span></div>
          <div class="btns" style="margin-top:10px"><span class="input">rainy sunday, reading a book…</span><span class="btn primary" style="flex:none">✨ Mood</span></div>`,
        ),
    )
  }

  // ---------- Ring ----------

  function ring() {
    const events = [
      {
        ic: '🛎️',
        what: 'Doorbell',
        note: 'Delivery driver with a pizza box',
        when: '9:42 PM',
        hot: true,
      },
      { ic: '🚶', what: 'Person', note: 'Walking up the path', when: '9:41 PM' },
      { ic: '📦', what: 'Person', note: 'Parcel left on the step', when: '2:03 PM' },
      { ic: '👀', what: 'Motion', note: 'Car in the driveway', when: '8:15 AM' },
    ]
    const list = events
      .map(
        (e) =>
          `<div class="ev${e.hot ? ' hot' : ''}"><span class="ic">${e.ic}</span><span class="what">${e.what}<small>${e.note}</small></span><span class="when">${e.when}</span></div>`,
      )
      .join('')
    return frame(
      { title: 'Front door', subtitle: 'Ring · battery 82% · Wi-Fi good' },
      `<div class="snap"><img src="doorcam.svg" alt="" /><span class="tag left"><span class="live-dot"></span>LIVE</span><span class="tag right">9:42 PM</span></div>
      <div class="events">${list}</div>
      <div class="btns"><span class="btn primary">Live view</span><span class="btn">Snapshot</span><span class="btn">History</span></div>`,
    )
  }

  // ---------- Meal ----------

  function meal() {
    const meals = [
      { name: 'Breakfast', foods: 'Oats, whey, blueberries', kcal: '520', done: true },
      { name: 'Lunch', foods: 'Chicken, rice, broccoli', kcal: '680', done: true },
      { name: 'Snack', foods: 'Greek yogurt, almonds', kcal: '310', done: true },
      { name: 'Dinner', foods: 'Salmon, sweet potato, greens', kcal: '720', done: true },
      { name: 'Evening', foods: 'Casein shake', kcal: '220', done: false },
    ]
    const list = meals
      .map(
        (m) =>
          `<div class="meal${m.done ? ' done' : ''}"><span class="check${m.done ? ' done' : ''}">${m.done ? '✓' : ''}</span><div><div class="name">${m.name}</div><div class="foods">${m.foods}</div></div><span class="kcal">${m.kcal} kcal</span></div>`,
      )
      .join('')
    return frame(
      {
        title: 'Meal plan',
        subtitle: 'Push day · day 2 of 4',
        aside: '<span class="chip gold" style="margin-top:3px">🔥 12 days</span>',
      },
      card('', list, { style: 'padding-top:6px;padding-bottom:6px' }) +
        card(
          'Supplements',
          `<div class="pins"><span class="chip green">✓ Vitamin D</span><span class="chip green">✓ Creatine</span><span class="chip">Fish oil</span><span class="chip">Magnesium</span></div>`,
          { aside: '2 of 4' },
        ) +
        `<div class="bar" style="margin-top:12px"><div class="row"><span class="label">4 of 5 meals · 2,230 of 2,450 kcal</span><span class="value">91%</span></div><div class="track"><div class="fill good" style="width:91%"></div></div></div>
        <div class="btns"><span class="btn">✨ Ask</span><span class="btn">Edit plan</span><span class="btn primary">End day</span></div>`,
    )
  }

  // ---------- Gratitude ----------

  function gratitude() {
    const entries = [
      {
        accent: '#ffd27a',
        prompt: '✨ What made you laugh today?',
        text: 'The dog stealing a whole bagel off the counter and looking proud of it.',
      },
      { accent: '#ffb86b', prompt: '✨ Who made your day easier?', text: '' },
      { accent: '#8fb8ff', prompt: "✨ What's one small win from today?", text: '' },
    ]
    const list = entries
      .map(
        (e) =>
          `<div class="entry" style="--accent:${e.accent}"><div class="prompt">${e.prompt}</div>${
            e.text
              ? `<div class="text">${e.text}</div>`
              : '<div class="btns" style="margin:0"><span class="input empty">Write it down…</span></div>'
          }</div>`,
      )
      .join('')
    return frame(
      {
        title: 'Gratitude',
        subtitle: 'Wednesday · 1 of 3 today',
        aside: '<span class="chip gold" style="margin-top:3px">🔥 23 days</span>',
      },
      card('', list, { style: 'padding:12px 14px' }) +
        '<div class="btns"><span class="btn">💛 Reflect on my journey</span></div>',
    )
  }

  // ---------- Usage ----------

  function usage() {
    return frame(
      { title: 'Usage', subtitle: 'Updated just now' },
      card(
        'Codex',
        bar('5-hour window', 72, 'good', 'Resets at 11:30 PM') +
          bar('Weekly', 58, 'good', 'Resets Mon 9:00 AM'),
        { dot: '#10a37f' },
      ) +
        card(
          'Claude',
          bar('5-hour window', 34, 'warn', 'Resets at 10:15 PM') +
            bar('Weekly', 66, 'good', 'Resets Sat 6:00 AM'),
          { dot: '#cc785c' },
        ) +
        card(
          'Claude API',
          bar(
            'AI budget (daily / monthly / total caps)',
            88,
            'good',
            '$0.12 today of $1 · $1.84 month of $5 · 23 calls today',
          ),
          { dot: '#d97757' },
        ),
    )
  }

  // ---------- Physique ----------

  const FIGURE =
    '<svg viewBox="0 0 60 80"><g fill="none" stroke="rgb(255 255 255 / 0.35)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="30" cy="16" r="6"/><path d="M18 30c4-4 20-4 24 0l3 20M18 30l-3 20M24 30l-1 22 2 22M36 30l1 22-2 22M30 52v20"/></g></svg>'

  function physique() {
    const tones = ['#4b3f74', '#3d4f74', '#5a3f63']
    const thumbs = ['Front', 'Side', 'Back']
      .map(
        (t, i) =>
          `<div class="thumb" style="background:linear-gradient(160deg, ${tones[i]}, #1b1a24)">${FIGURE}<span>${t}</span></div>`,
      )
      .join('')
    return frame(
      { title: 'Physique', subtitle: 'Check-in #14 · Sunday' },
      `<div class="thumbs">${thumbs}</div>` +
        card(
          '',
          `<div class="score"><div class="big">7.8<small> /10</small></div><div class="pins"><span class="chip">Shoulders 8.2</span><span class="chip">Arms 7.9</span><span class="chip">Core 7.1</span><span class="chip">Legs 7.6</span></div></div>
          <div class="verdict">✨ Shoulders and arms are up since #12. Core is lagging. Keep the cut going three more weeks.</div>`,
          { style: 'margin-top:10px' },
        ) +
        '<div class="btns"><span class="btn">New check-in</span><span class="btn primary">✨ Judge me</span></div>',
    )
  }

  // ---------- Weight (panel family) ----------

  function weight() {
    const rnd = seeded(42)
    const days = 30
    const daily = []
    for (let i = 0; i < days; i++) {
      const v = 185.2 - i * 0.12 + (rnd() - 0.5) * 1.3
      daily.push(i === 11 || i === 19 ? null : Math.round(v * 10) / 10)
    }
    daily[days - 1] = 181.6
    const avg = daily.map((_, i) => {
      const win = daily.slice(Math.max(0, i - 6), i + 1).filter((v) => v !== null)
      return win.reduce((a, b) => a + b, 0) / win.length
    })
    const W = 290
    const H = 104
    const lo = 179.5
    const hi = 186.5
    const x = (i) => 28 + (i * (W - 34)) / (days - 1)
    const y = (v) => 6 + ((hi - v) / (hi - lo)) * (H - 20)
    const grid = [180, 182, 184, 186]
      .map(
        (g) =>
          `<line x1="26" x2="${W}" y1="${y(g)}" y2="${y(g)}" stroke="#262a31"/><text x="0" y="${y(g) + 3}">${g}</text>`,
      )
      .join('')
    const line = avg.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join('')
    const area = `${line}L${x(days - 1)} ${H - 14}L${x(0)} ${H - 14}Z`
    const dots = daily
      .map((v, i) =>
        v === null
          ? ''
          : `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="2" fill="#73bf69" opacity="0.55"/>`,
      )
      .join('')
    const labels = ['Oct 6', 'Oct 20', 'Nov 4']
      .map(
        (t, i) =>
          `<text x="${x(i * 14.5)}" y="${H - 2}" text-anchor="${i === 2 ? 'end' : 'middle'}">${t}</text>`,
      )
      .join('')
    const dailyChart = `<svg class="chart" viewBox="0 0 ${W} ${H}">${grid}<path d="${area}" fill="#73bf69" opacity="0.13"/><path d="${line}" fill="none" stroke="#73bf69" stroke-width="2"/>${dots}<circle cx="${x(days - 1)}" cy="${y(181.6)}" r="3.5" fill="#73bf69" stroke="#111217" stroke-width="1.5"/>${labels}</svg>`

    const weeks = [
      192.8, 191.6, 190.9, 189.7, 189.2, 188.0, 187.1, 186.4, 185.3, 184.6, 183.2, 182.3,
    ]
    const bw = 8.5
    const bars = weeks
      .map((v, i) => {
        const h = ((v - 178) / (194 - 178)) * 58
        return `<rect x="${i * 11.4}" y="${62 - h}" width="${bw}" height="${h}" rx="1" fill="#5794f2" opacity="${0.45 + i * 0.05}"/>`
      })
      .join('')
    const weekly = `<svg class="chart" viewBox="0 0 134 74">${bars}<text x="0" y="73">12 wks ago</text><text x="134" y="73" text-anchor="end">now</text></svg>`

    const rh = seeded(7)
    let cells = ''
    for (let c = 0; c < 12; c++)
      for (let r = 0; r < 7; r++) {
        const missed =
          (c === 2 && r === 5) ||
          (c === 6 && r === 6) ||
          (c === 9 && r === 0) ||
          (c === 11 && r > 2)
        const fill = c === 11 && r > 2 ? '#1b1e23' : missed ? '#22252b' : '#73bf69'
        const op = missed || (c === 11 && r > 2) ? 1 : 0.55 + rh() * 0.45
        cells += `<rect x="${c * 11.2}" y="${r * 9.6}" width="9" height="7.8" rx="1.2" fill="${fill}" opacity="${op.toFixed(2)}"/>`
      }
    const heat = `<svg class="chart" viewBox="0 0 134 74">${cells}<text x="0" y="73">81 of 84 days</text></svg>`

    const stat = (t, v, unit, color) =>
      `<div class="stat"><div class="t">${t}</div><div class="v" style="color:${color}">${v}<small> ${unit}</small></div></div>`
    return frame(
      { title: 'Weight', subtitle: 'Weighed in today at 7:12 AM', family: 'panel' },
      `<div class="stats">${stat('Current', '181.6', 'lb', '#fff')}${stat('Change 7d', '−0.9', 'lb', '#73bf69')}${stat('Change 30d', '−3.4', 'lb', '#73bf69')}${stat('Since start', '−11.2', 'lb', '#73bf69')}</div>` +
        card('Daily weight', dailyChart, { aside: '— 7-day avg', style: 'margin-top:6px' }) +
        `<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:6px">${card('Weekly average', weekly)}${card('Logging consistency', heat).replace('card"', 'card" style="margin:0"')}</div>`,
    )
  }

  // ---------- WHOOP (panel family) ----------

  function whoop() {
    const C = 2 * Math.PI * 29
    const dial = (frac, num, lbl, sub, color) =>
      `<div class="dial"><div class="ring"><svg width="70" height="70" viewBox="0 0 70 70"><circle cx="35" cy="35" r="29" fill="none" stroke="#22252b" stroke-width="7"/><circle cx="35" cy="35" r="29" fill="none" stroke="${color}" stroke-width="7" stroke-linecap="round" stroke-dasharray="${(frac * C).toFixed(1)} ${C.toFixed(1)}"/></svg><div class="num" style="color:${color}">${num}</div></div><div class="lbl">${lbl}</div><div class="sub">${sub}</div></div>`
    const week = [62, 45, 81, 31, 70, 88, 78]
    const zone = (v) => (v >= 67 ? '#73bf69' : v >= 34 ? '#fade2a' : '#f2495c')
    const bars = week
      .map((v, i) => {
        const h = (v / 100) * 52
        const x = 8 + i * 40
        return `<rect x="${x}" y="${62 - h}" width="24" height="${h}" rx="2" fill="${zone(v)}" opacity="0.85"/><text x="${x + 12}" y="${58 - h}" text-anchor="middle" style="fill:#ccccdc">${v}</text><text x="${x + 12}" y="74" text-anchor="middle">${'TWTFSSM'[i]}</text>`
      })
      .join('')
    return frame(
      { title: 'WHOOP', subtitle: 'Synced at 7:05 AM', family: 'panel' },
      card(
        '',
        `<div class="dials">${dial(0.78, '78%', 'Recovery', 'HRV 64 ms', '#73bf69')}${dial(12.4 / 21, '12.4', 'Strain', 'of 21', '#5794f2')}${dial(0.91, '91%', 'Sleep', '7h 42m', '#b877d9')}</div>`,
      ) + card('Recovery, last 7 days', `<svg class="chart" viewBox="0 0 290 78">${bars}</svg>`),
    )
  }

  window.WB = { hue, ring, meal, gratitude, usage, physique, weight, whoop }
})()
