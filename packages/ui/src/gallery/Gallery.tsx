// The design-system gallery: every component in each family, then v0.1's widgets rebuilt
// from them with made-up data, over a choice of backdrops to judge the glass against. The hub
// mounts it at /gallery; `pnpm --filter @silas/ui gallery` serves it on its own.
import { useState, type ReactNode } from 'react'
import { BarChart } from '../charts/BarChart.tsx'
import { Legend, RangePicker } from '../charts/ChartControls.tsx'
import { ComboChart, type ComboDay } from '../charts/ComboChart.tsx'
import { addDays, daysBetween, shortDate, weekStart } from '../charts/days.ts'
import { Heatmap } from '../charts/Heatmap.tsx'
import { TimeSeries, type ChartPoint } from '../charts/TimeSeries.tsx'
import { Button } from '../components/Button.tsx'
import { Card } from '../components/Card.tsx'
import { Chip } from '../components/Chip.tsx'
import { Dial } from '../components/Dial.tsx'
import { ProgressBar } from '../components/ProgressBar.tsx'
import { Slider } from '../components/Slider.tsx'
import { Sparkline } from '../components/Sparkline.tsx'
import { StaleBadge } from '../components/StaleBadge.tsx'
import { Stat } from '../components/Stat.tsx'
import { Toggle } from '../components/Toggle.tsx'
import { WidgetCompactContext, type WidgetCompact } from '../components/WidgetChrome.tsx'
import {
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  WidgetFamilyOverride,
  WidgetFrame,
} from '../components/WidgetFrame.tsx'
import { ACCENTS, FAMILIES, TONES, tokens, type Family } from '../tokens.ts'
import styles from './Gallery.module.css'

const BACKDROPS = {
  'v0.1 preview': '#3a4a6a',
  'Dark wallpaper': 'radial-gradient(circle at 20% 20%, #3b2f5c, #10131c 60%)',
  'Bright wallpaper': 'linear-gradient(135deg, #8ab4d8, #e8c39e 55%, #6a8f6b)',
} as const
type Backdrop = keyof typeof BACKDROPS

const NOW = new Date('2026-11-02T12:00:00Z')
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000)
/** A made-up weight trend, gently falling. */
const TREND = [
  176.2, 175.8, 176.0, 175.1, 175.4, 174.6, 174.9, 174.0, 173.6, 173.9, 173.1, 172.8, 173.0, 172.4,
]

export function Gallery() {
  const [backdrop, setBackdrop] = useState<Backdrop>('v0.1 preview')
  return (
    <div className={styles.page} style={{ background: BACKDROPS[backdrop] }}>
      <header className={styles.bar}>
        <h1>Silas Portals design system</h1>
        <label>
          Backdrop{' '}
          <select
            value={backdrop}
            onChange={(e) => {
              setBackdrop(e.currentTarget.value as Backdrop)
            }}
          >
            {Object.keys(BACKDROPS).map((b) => (
              <option key={b}>{b}</option>
            ))}
          </select>
        </label>
      </header>

      <h2 className={styles.heading}>v0.1 widgets, rebuilt</h2>
      <div className={styles.row}>
        <UsageWidget />
        <HueWidget />
        <WhoopWidget />
        <WeightWidget />
      </div>

      <h2 className={styles.heading}>Compact lines</h2>
      <div className={styles.row}>
        <CompactSamples />
      </div>

      <h2 className={styles.heading}>In the console (the page sets the family)</h2>
      <div className={styles.row}>
        <WidgetFamilyOverride value="console">
          <UsageWidget />
          <HueWidget />
          <WhoopWidget />
        </WidgetFamilyOverride>
      </div>

      <h2 className={styles.heading}>Components</h2>
      <div className={styles.row}>
        {FAMILIES.map((family) => (
          <Components key={family} family={family} />
        ))}
      </div>

      <h2 className={styles.heading}>Tokens</h2>
      <div className={styles.row}>
        {FAMILIES.map((family) => (
          <Swatches key={family} family={family} />
        ))}
      </div>
    </div>
  )
}

function UsageWidget() {
  return (
    <WidgetFrame family="glass" title="Usage" subtitle="Updated just now" width={340}>
      <Card title="Claude" accent="warn">
        <ProgressBar label="5-hour" value={64} valueText="64% left" meta="Resets in 2 h 10 min" />
        <ProgressBar label="Weekly" value={18} valueText="18% left" meta="Resets Tue 9:00" />
      </Card>
      <Card title="Codex" accent="info">
        <ProgressBar label="5-hour" value={92} valueText="92% left" />
      </Card>
      <Card title="API spend" accent="good">
        <div className={styles.stats}>
          <Stat label="Today" value="$0.21" sub="of $1.00" />
          <Stat label="This month" value="$1.84" sub="of $5.00" />
        </div>
      </Card>
    </WidgetFrame>
  )
}

function HueWidget() {
  const [on, setOn] = useState(true)
  const [bri, setBri] = useState(70)
  const [desk, setDesk] = useState(false)
  return (
    <WidgetFrame
      family="glass"
      title="Lights"
      subtitle="2 rooms · 1 on"
      width={340}
      lock={{ locked: true, onToggle: () => undefined }}
    >
      <Card title="Living room" aside={`${String(bri)}%`}>
        <div className={styles.inline}>
          <Slider label="Living room brightness" value={bri} onChange={setBri} />
          <Toggle label="Living room" checked={on} onChange={setOn} />
        </div>
        <div className={styles.buttons}>
          <Button>Relax</Button>
          <Button>Read</Button>
          <Button variant="primary">Concentrate</Button>
        </div>
      </Card>
      <Card title="Desk">
        <div className={styles.inline}>
          <Slider label="Desk brightness" value={35} onChange={() => undefined} disabled={!desk} />
          <Toggle label="Desk" checked={desk} onChange={setDesk} />
        </div>
      </Card>
    </WidgetFrame>
  )
}

/** A made-up week: recovery by zone, with strain over it. */
const WEEK = [
  { label: 'Tue', bar: 66, line: 9.4 },
  { label: 'Wed', bar: null, line: null },
  { label: 'Thu', bar: 45, line: 15.0 },
  { label: 'Fri', bar: 21, line: 18.1 },
  { label: 'Sat', bar: 58, line: 10.8 },
  { label: 'Sun', bar: 74, line: 12.2 },
  { label: 'Mon', bar: 82, line: 14.2 },
].map((d): ComboDay =>
  d.bar === null ? d : { ...d, tone: d.bar >= 67 ? 'good' : d.bar >= 34 ? 'warn' : 'bad' },
)

function WhoopWidget() {
  return (
    <WidgetFrame family="panel" title="WHOOP" subtitle="✓ Updated 8 min ago" width={300}>
      <Card>
        <div className={styles.dials}>
          <Dial label="Recovery" fraction={0.82} display="82%" tone="good" sub="green" />
          <Dial label="Strain" fraction={14.2 / 21} display="14.2" tone="info" sub="of 21" />
          <Dial label="Sleep" fraction={0.91} display="91%" tone="info" sub="7:40 h" />
        </div>
      </Card>
      <Card title="Last 7 days">
        <ComboChart
          days={WEEK}
          label="Recovery and strain over the last 7 days"
          emptyText="No history yet"
          barMax={100}
          barTicks={[0, 50, 100]}
          lineMax={21}
          lineTicks={[0, 7, 14, 21]}
        />
      </Card>
    </WidgetFrame>
  )
}

type Range = (typeof RANGES)[number]
const RANGES = ['30d', '90d', '1y', 'All'] as const
const RANGE_DAYS: Record<Range, number> = { '30d': 30, '90d': 90, '1y': 365, All: Infinity }

const TODAY = '2026-11-02'
/** 200 made-up mornings, gently falling, with a few days skipped. */
const DAYS: ChartPoint[] = Array.from({ length: 200 }, (_, i) => ({
  day: addDays(TODAY, i - 199),
  value: Math.round((182 - i * 0.05 + Math.sin(i / 3) * 0.9) * 10) / 10,
})).filter((_, i) => i % 9 !== 4)
const AVERAGE: ChartPoint[] = DAYS.map((p) => {
  const week = DAYS.filter((q) => q.day <= p.day && daysBetween(q.day, p.day) < 7)
  return { day: p.day, value: week.reduce((sum, q) => sum + q.value, 0) / week.length }
})

/** v0.1's weight widget, rebuilt from the Panel charts with made-up data. */
function WeightWidget() {
  const [range, setRange] = useState<Range>('90d')
  const from = range === 'All' ? (DAYS[0]?.day ?? TODAY) : addDays(TODAY, -RANGE_DAYS[range] + 1)
  const shown = DAYS.filter((p) => p.day >= from)
  const monday = weekStart(TODAY)
  const weeks = Array.from({ length: 12 }, (_, i) => {
    const start = addDays(monday, -7 * (11 - i))
    const vs = DAYS.filter((p) => p.day >= start && daysBetween(start, p.day) < 7)
    const avg = vs.length === 0 ? null : vs.reduce((sum, p) => sum + p.value, 0) / vs.length
    return {
      label: shortDate(start),
      value: avg,
      title:
        avg === null
          ? ''
          : `Week of ${shortDate(start)}: ${avg.toFixed(1)} lbs (${String(vs.length)} days)`,
    }
  })
  const lastWeek = weeks.at(-1)?.value ?? null
  return (
    <WidgetFrame
      family="panel"
      title="Weight"
      subtitle="Last weigh-in this morning"
      width={560}
      actions={
        <StaleBadge updatedAt={minutesAgo(60 * 30)} staleAfterMs={24 * 3_600_000} now={NOW} />
      }
    >
      <div className={styles.tiles4}>
        <Card title="Current">
          <Stat value="172.4" unit="lbs" sub="Nov 2" />
        </Card>
        <Card title="Change 7d">
          <Stat value="-0.6" unit="lbs" tone="good" sub="from 173.0" />
        </Card>
        <Card title="Change 30d">
          <Stat value="-1.4" unit="lbs" tone="good" sub="from 173.8" />
        </Card>
        <Card title="Since start">
          <Stat value="-9.6" unit="lbs" tone="good" sub="from 182.0" />
        </Card>
      </div>
      <Card
        title="Daily weight"
        aside={
          <span className={styles.inline}>
            <Legend items={['daily', '7d avg']} />
            <RangePicker options={RANGES} value={range} onChange={setRange} label="Range" />
          </span>
        }
      >
        <TimeSeries
          points={shown}
          average={AVERAGE.filter((p) => p.day >= from)}
          from={from}
          to={TODAY}
          label={`Daily weight over ${range}, falling`}
          emptyText="No weigh-ins yet."
          width={518}
          height={132}
        />
      </Card>
      <div className={styles.tiles2}>
        <Card title="Weekly average (12 wks)">
          <BarChart
            bars={weeks}
            label="Weekly averages over 12 weeks, falling"
            emptyText="Weekly averages appear once you start logging."
            {...(lastWeek === null ? {} : { valueText: lastWeek.toFixed(1) })}
            width={248}
            height={104}
          />
        </Card>
        <Card title="Logging consistency">
          <div className={styles.inline}>
            <Heatmap
              end={TODAY}
              marked={new Set(DAYS.map((p) => p.day))}
              label="Days logged over 12 weeks"
            />
            <Stat value="4" sub="day streak" tone="good" />
          </div>
        </Card>
      </div>
    </WidgetFrame>
  )
}

const FAMILY_TITLE: Record<Family, string> = {
  glass: 'Glass family',
  panel: 'Panel family',
  console: 'Console family',
}

function Components({ family }: { family: Family }) {
  const [checked, setChecked] = useState(true)
  const [value, setValue] = useState(40)
  const [locked, setLocked] = useState(false)
  return (
    <WidgetFrame
      family={family}
      title={FAMILY_TITLE[family]}
      subtitle="Every component, as it looks here"
      width={360}
      lock={{
        locked,
        onToggle: () => {
          setLocked(!locked)
        },
      }}
    >
      <Card title="Stats" accent="gold">
        <div className={styles.stats}>
          <Stat label="Plain" value="128" unit="bpm" sub="resting" />
          <Stat label="Good" value="82%" tone="good" />
          <Stat label="Bad" value="--" tone="bad" sub="no data" />
        </div>
      </Card>
      <Card title="Bars and gauges" accent="blue">
        <ProgressBar label="Auto colour, 64%" value={64} valueText="64%" />
        <ProgressBar label="Auto colour, 32%" value={32} valueText="32%" />
        <ProgressBar label="Auto colour, 8%" value={8} valueText="8%" meta="A meta line" />
        <ProgressBar label="No data yet" value={null} valueText="n/a" />
        <div className={styles.dials}>
          {TONES.map((t, i) => (
            <Dial
              key={t}
              label={t}
              fraction={0.3 + i * 0.15}
              display={String(30 + i * 15)}
              tone={t}
            />
          ))}
        </div>
        <Sparkline values={TREND} label="A sample trend" width={300} height={40} />
      </Card>
      <Card title="Controls" accent="green">
        <div className={styles.inline}>
          <Toggle label="A toggle" checked={checked} onChange={setChecked} />
          <Toggle label="A disabled toggle" checked={false} onChange={() => undefined} disabled />
          <Slider label="A slider" value={value} onChange={setValue} />
        </div>
        <div className={styles.buttons}>
          <Button>Default</Button>
          <Button variant="primary">Primary</Button>
          <Button disabled>Disabled</Button>
        </div>
      </Card>
      <Card title="Status" accent="red">
        <div className={styles.buttons}>
          <StaleBadge updatedAt={minutesAgo(5)} staleAfterMs={3_600_000} now={NOW} />
          <StaleBadge updatedAt={minutesAgo(180)} staleAfterMs={3_600_000} now={NOW} />
          <StaleBadge updatedAt={null} staleAfterMs={3_600_000} now={NOW} />
          <StaleBadge updatedAt={minutesAgo(30)} staleAfterMs={3_600_000} offline now={NOW} />
        </div>
        <p className={styles.note}>A fresh badge renders nothing, so only three show.</p>
      </Card>
      <Card title="Chips" accent="gold">
        <div className={styles.buttons}>
          <Chip tone="good">3 waiting</Chip>
          <Chip tone="warn">6 days left</Chip>
          <Chip tone="neutral">Draft</Chip>
        </div>
      </Card>
    </WidgetFrame>
  )
}

/** #295's one-line view, folded as on the desktop: a value, then the shared state words. */
function CompactSamples() {
  const folded: WidgetCompact = {
    setting: null,
    defaultOn: true,
    expanded: false,
    reducedMotion: true,
  }
  return (
    <WidgetCompactContext.Provider value={folded}>
      <WidgetFrame
        family="glass"
        title="Ring"
        compact={{ value: '82%', state: 'Quiet', tone: 'good' }}
        width={300}
      >
        {null}
      </WidgetFrame>
      <WidgetFrame
        family="panel"
        title="Example Portal"
        compact={{
          value: '--',
          state: COMPACT_STATE_TEXT.needsSetup,
          tone: COMPACT_STATE_TONE.needsSetup,
        }}
        width={300}
      >
        {null}
      </WidgetFrame>
      <WidgetFrame
        family="glass"
        title="Zorbulon"
        compact={{
          value: '--',
          state: COMPACT_STATE_TEXT.offline,
          tone: COMPACT_STATE_TONE.offline,
        }}
        width={300}
      >
        {null}
      </WidgetFrame>
    </WidgetCompactContext.Provider>
  )
}

function Swatches({ family }: { family: Family }) {
  const t = tokens[family]
  const chip = (name: string, color: string) => (
    <div key={name} className={styles.swatch}>
      <span style={{ background: color }} />
      <code>{name}</code>
    </div>
  )
  const group = (title: string, children: ReactNode) => (
    <Card title={title}>
      <div className={styles.swatches}>{children}</div>
    </Card>
  )
  return (
    <WidgetFrame family={family} title={`${family} tokens`} width={360}>
      {group(
        'Tones',
        TONES.flatMap((tone) => [chip(tone, t.tone[tone][0]), chip(`${tone}-to`, t.tone[tone][1])]),
      )}
      {group(
        'Text',
        Object.entries(t.text).map(([k, v]) => chip(k, v)),
      )}
      {family === 'glass' &&
        group(
          'Accents',
          Object.entries(ACCENTS).map(([k, v]) => chip(k, v)),
        )}
      <Card title="Type">
        <p className={styles.type} style={{ fontFamily: t.font.ui }}>
          UI: {t.font.ui.split(',')[0]}
        </p>
        <p className={styles.type} style={{ fontFamily: t.font.number }}>
          Numbers: 0123456789 {t.font.number.split(',')[0]}
        </p>
      </Card>
    </WidgetFrame>
  )
}
