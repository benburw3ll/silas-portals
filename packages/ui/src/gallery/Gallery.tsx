// The design-system gallery: every component in both families, then v0.1's widgets rebuilt
// from them with made-up data, over a choice of backdrops to judge the glass against. The hub
// mounts it at /gallery; `pnpm --filter @widgetbutler/ui gallery` serves it on its own.
import { useState, type ReactNode } from 'react'
import { Button } from '../components/Button.tsx'
import { Card } from '../components/Card.tsx'
import { Dial } from '../components/Dial.tsx'
import { ProgressBar } from '../components/ProgressBar.tsx'
import { Slider } from '../components/Slider.tsx'
import { Sparkline } from '../components/Sparkline.tsx'
import { StaleBadge } from '../components/StaleBadge.tsx'
import { Stat } from '../components/Stat.tsx'
import { Toggle } from '../components/Toggle.tsx'
import { WidgetFrame } from '../components/WidgetFrame.tsx'
import { ACCENTS, TONES, tokens, type Family } from '../tokens.ts'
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
        <h1>WidgetButler design system</h1>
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

      <h2 className={styles.heading}>Components</h2>
      <div className={styles.row}>
        <Components family="glass" />
        <Components family="panel" />
      </div>

      <h2 className={styles.heading}>Tokens</h2>
      <div className={styles.row}>
        <Swatches family="glass" />
        <Swatches family="panel" />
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

function WhoopWidget() {
  return (
    <WidgetFrame family="panel" title="WHOOP" subtitle="Synced 8 min ago" width={300}>
      <Card>
        <div className={styles.dials}>
          <Dial label="Recovery" fraction={0.82} display="82%" tone="good" sub="HRV 64" />
          <Dial label="Strain" fraction={14.2 / 21} display="14.2" tone="info" sub="of 21" />
          <Dial label="Sleep" fraction={0.91} display="91%" tone="info" sub="7 h 40" />
          <Dial label="Stress" fraction={null} display="--" sub="no data" />
        </div>
      </Card>
    </WidgetFrame>
  )
}

function WeightWidget() {
  return (
    <WidgetFrame
      family="panel"
      title="Weight"
      subtitle="Last weigh-in this morning"
      width={340}
      actions={
        <StaleBadge updatedAt={minutesAgo(60 * 30)} staleAfterMs={24 * 3_600_000} now={NOW} />
      }
    >
      <div className={styles.tiles}>
        <Card title="Current">
          <Stat value="172.4" unit="lb" sub="this morning" />
        </Card>
        <Card title="7-day avg">
          <Stat value="172.9" unit="lb" sub="-0.6 vs last week" tone="good" />
        </Card>
        <Card title="30-day change">
          <Stat value="-3.8" unit="lb" tone="good" />
        </Card>
      </div>
      <Card title="Trend · 90 days">
        <Sparkline
          values={TREND}
          label="Weight over 90 days, falling"
          tone="good"
          width={300}
          height={56}
        />
      </Card>
    </WidgetFrame>
  )
}

function Components({ family }: { family: Family }) {
  const [checked, setChecked] = useState(true)
  const [value, setValue] = useState(40)
  const [locked, setLocked] = useState(false)
  return (
    <WidgetFrame
      family={family}
      title={family === 'glass' ? 'Glass family' : 'Panel family'}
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
    </WidgetFrame>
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
