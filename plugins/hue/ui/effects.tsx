// Light animations in the studio (#938): a card an animation with a small moving preview, the
// speed, drift's theme, sunrise's length or a stop-after time, Start and Stop; and the stage's
// "running" line. The previews move with the Web Animations API, not a <style> block: core's
// content security policy refuses a style block a widget renders (red-light's rules.tsx, #701).
// None moves when the owner asks for less motion.
import { useAction } from '@silas/sdk/react'
import { Button, Num, Slider, useFocusRing } from '@silas/ui'
import { useEffect, useId, useRef, useState, type CSSProperties } from 'react'
import type { z } from 'zod'
import { ctRgb, hsRgb } from '../colour.ts'
import {
  dashboard,
  startEffect,
  stopEffect,
  type EffectId,
  type Room,
  type RunningEffect,
  type Theme,
} from '../contract.ts'
import { BUILT_IN_THEMES, EFFECTS, type EffectInfo } from '../presets.ts'
import {
  cut,
  glow,
  kelvinColour,
  muted,
  plain,
  pressed,
  RAINBOW,
  rgb,
  unpressed,
  useReducedMotion,
  warn,
} from './shared.tsx'
import { useThemes, type Target } from './themes.tsx'

type Speed = RunningEffect['speed']
type Refusal = NonNullable<z.output<typeof startEffect.output>['reason']>

const SPEEDS: readonly Speed[] = ['slow', 'medium', 'fast']
const SPEED_WORD: Record<Speed, string> = { slow: 'Slow', medium: 'Medium', fast: 'Fast' }
/** How much longer or shorter a preview's loop runs at each speed. */
const PACE: Record<Speed, number> = { slow: 1.6, medium: 1, fast: 0.55 }

/** Why an animation didn't start, in words. */
const REFUSED: Record<Refusal, string> = {
  locked: 'A lock holds these lights, so they can’t be animated until it ends.',
  'no-lights': 'No light here can show it.',
  'unknown-theme': 'That theme is gone. Pick another.',
  'needs-theme': 'Pick a theme to drift through.',
}

/** "Stop after": never, or these minutes (hue.startEffect takes up to 480). */
const STOP_AFTER: readonly (readonly [number, string])[] = [
  [15, '15 min'],
  [30, '30 min'],
  [60, '1 h'],
  [120, '2 h'],
  [240, '4 h'],
  [480, '8 h'],
]

/** A preview's loop: what moves, how long one pass takes at medium, and how it eases. */
interface Motion {
  frames: Keyframe[]
  ms: number
  easing: string
  direction: PlaybackDirection
}

const slide = (to: number): Keyframe => ({ backgroundPosition: `${String(to)}% 50%` })

const MOTION: Record<EffectId, Motion> = {
  drift: {
    frames: [slide(0), slide(100)],
    ms: 7000,
    easing: 'ease-in-out',
    direction: 'alternate',
  },
  aurora: {
    frames: [
      { ...slide(0), opacity: 0.7 },
      { ...slide(55), opacity: 1 },
      { ...slide(100), opacity: 0.8 },
    ],
    ms: 11_000,
    easing: 'ease-in-out',
    direction: 'alternate',
  },
  breathe: {
    frames: [{ opacity: 0.25 }, { opacity: 1 }],
    ms: 2600,
    easing: 'ease-in-out',
    direction: 'alternate',
  },
  candle: {
    frames: [
      { opacity: 1 },
      { opacity: 0.7, offset: 0.14 },
      { opacity: 0.95, offset: 0.3 },
      { opacity: 0.62, offset: 0.47 },
      { opacity: 0.9, offset: 0.65 },
      { opacity: 0.78, offset: 0.83 },
      { opacity: 1 },
    ],
    ms: 1700,
    easing: 'linear',
    direction: 'normal',
  },
  party: {
    frames: [slide(0), slide(100)],
    ms: 2400,
    easing: 'steps(5, jump-none)',
    direction: 'normal',
  },
  colorloop: {
    frames: [{ filter: 'hue-rotate(0deg)' }, { filter: 'hue-rotate(360deg)' }],
    ms: 6000,
    easing: 'linear',
    direction: 'normal',
  },
  sunrise: {
    frames: [slide(0), { ...slide(100), offset: 0.75 }, slide(100)],
    ms: 6500,
    easing: 'ease-in-out',
    direction: 'normal',
  },
}

const preset = (id: string) => BUILT_IN_THEMES.find((t) => t.id === id)?.colors ?? []
const AURORA = preset('aurora')
const EMBER = preset('ember')
const PARTY = [...preset('neon-night'), ...preset('synthwave')]
/** A dim red glow up to a bright warm white, as sunrise climbs. */
const SUNRISE = [
  rgb(hsRgb(0, 254).map((v) => v * 0.4)),
  rgb(hsRgb(1800, 254)),
  rgb(hsRgb(5500, 230)),
  rgb(ctRgb(400)),
  rgb(ctRgb(300)),
]

/** A preview's still look: its colours and how much wider than the strip they are laid out. */
interface Paint {
  image?: string
  colour?: string
  size?: string
}

const loop = (colours: readonly string[]) =>
  `linear-gradient(90deg, ${[...colours, colours[0] ?? ''].join(', ')})`

/** Hard stops, one colour a band: the strip shows one band at a time. */
const bands = (colours: readonly string[]) =>
  `linear-gradient(90deg, ${colours
    .map((c, i) => {
      const from = (i / colours.length) * 100
      const to = ((i + 1) / colours.length) * 100
      return `${c} ${from.toFixed(2)}% ${to.toFixed(2)}%`
    })
    .join(', ')})`

/** How an animation's preview looks: drift in its theme, breathe in the room's own colours. */
function paintOf(effect: EffectId, theme: Theme | undefined, room: Room | undefined): Paint {
  switch (effect) {
    case 'drift': {
      const colours = theme?.colors ?? preset('sunset')
      return { image: loop(colours), size: '300% 100%' }
    }
    case 'aurora':
      return { image: loop(AURORA), size: '300% 100%' }
    case 'breathe': {
      const colours = room?.colors ?? []
      if (colours.length >= 2) return { image: `linear-gradient(90deg, ${colours.join(', ')})` }
      return { colour: colours[0] ?? kelvinColour(2700) }
    }
    case 'candle':
      return { image: loop([...EMBER, ...EMBER.slice(0, -1).reverse()]) }
    case 'party':
      return { image: bands(PARTY), size: `${String(PARTY.length * 100)}% 100%` }
    case 'colorloop':
      return { image: `linear-gradient(90deg, ${RAINBOW.join(', ')})` }
    case 'sunrise':
      return { image: `linear-gradient(90deg, ${SUNRISE.join(', ')})`, size: '500% 100%' }
  }
}

/** An animation's preview: a thin strip in its colours, moving as the lights will. */
function EffectStrip(props: {
  effect: EffectId
  speed: Speed
  theme?: Theme | undefined
  room?: Room | undefined
  height?: number
  style?: CSSProperties
}) {
  const { effect, speed, height = 6 } = props
  const reduced = useReducedMotion()
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const el = ref.current
    // A DOM without the Web Animations API (a test DOM) shows the still strip.
    if (el === null || reduced || typeof el.animate !== 'function') return
    const m = MOTION[effect]
    const a = el.animate(m.frames, {
      duration: m.ms * PACE[speed],
      iterations: Number.POSITIVE_INFINITY,
      easing: m.easing,
      direction: m.direction,
    })
    return () => {
      a.cancel()
    }
  }, [effect, speed, reduced])
  const paint = paintOf(effect, props.theme, props.room)
  const first = props.theme?.colors[0] ?? props.room?.colors[0] ?? SUNRISE[1] ?? ''
  return (
    <span
      ref={ref}
      aria-hidden
      style={{
        display: 'block',
        height,
        borderRadius: height / 2,
        backgroundColor: paint.colour ?? 'var(--wb-chart-empty)',
        backgroundImage: paint.image,
        backgroundSize: paint.size,
        backgroundPosition: '0% 50%',
        boxShadow: `0 0 12px -2px ${glow(first, 50)}`,
        ...props.style,
      }}
    />
  )
}

function EffectCard(props: {
  info: EffectInfo
  chosen: boolean
  running: boolean
  speed: Speed
  theme: Theme | undefined
  room: Room
  onChoose: () => void
}) {
  const { info } = props
  const ring = useFocusRing()
  const about = useId()
  const tag = useId()
  return (
    <button
      type="button"
      aria-pressed={props.chosen}
      aria-label={info.name}
      aria-describedby={props.running ? `${tag} ${about}` : about}
      onClick={props.onChoose}
      {...ring.focus}
      style={{
        ...plain,
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        minWidth: 0,
        padding: 10,
        borderRadius: 12,
        background: props.chosen ? 'var(--wb-control-hover-bg)' : 'var(--wb-card-bg)',
        border: `1px solid ${props.chosen ? 'var(--wb-text-secondary)' : 'var(--wb-card-border)'}`,
        ...ring.ring,
      }}
    >
      <EffectStrip effect={info.id} speed={props.speed} theme={props.theme} room={props.room} />
      <span style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
        <span style={{ ...cut, flex: 1, minWidth: 0, fontSize: 13, fontWeight: 600 }}>
          {info.name}
        </span>
        {props.running && (
          <span id={tag} style={{ ...muted, color: 'var(--wb-text)', fontWeight: 600 }}>
            Running
          </span>
        )}
      </span>
      <span id={about} style={{ ...muted, lineHeight: 1.35 }}>
        {info.description}
      </span>
    </button>
  )
}

/** A select: its size and shape only; its colours come from the one select rule (the menu tokens). */
const select: CSSProperties = {
  padding: '5px 8px',
  borderRadius: 'var(--wb-control-radius)',
  border: '1px solid var(--wb-control-border)',
  font: 'inherit',
  fontSize: 12,
}

/**
 * The studio's Animations panel: the cards, then the chosen one's options and Start; Stop while
 * one runs on the target. A refusal says why in words.
 */
export function EffectsPanel(props: {
  room: Room
  target: Target
  running: RunningEffect | undefined
}) {
  const { room, target, running } = props
  const all = useThemes()
  // Drift needs colours to glide between: themes of two or more.
  const drifts = all.filter((t) => t.colors.length >= 2)
  const start = useAction(startEffect, { invalidates: [dashboard] })
  const stop = useAction(stopEffect, { invalidates: [dashboard] })
  const [chosen, setChosen] = useState<EffectId>(running?.effect ?? 'drift')
  const [speed, setSpeed] = useState<Speed>(running?.speed ?? 'medium')
  const [themeId, setThemeId] = useState<string | null>(running?.theme ?? null)
  const [sunrise, setSunrise] = useState(20)
  const [after, setAfter] = useState<number | null>(null)
  const [refused, setRefused] = useState<string | null>(null)
  const info = EFFECTS.find((e) => e.id === chosen)
  const driftTheme = drifts.find((t) => t.id === themeId) ?? drifts[0]
  // Start and Stop each clear the other's old error, so a line never outlives the next press.
  const failed = start.error ?? stop.error
  const go = (e: EffectInfo) => {
    setRefused(null)
    stop.reset()
    start.mutate(
      {
        room: target.id,
        effect: e.id,
        speed,
        ...(e.needsTheme && driftTheme !== undefined ? { theme: driftTheme.id } : {}),
        ...(e.once ? { minutes: sunrise } : after === null ? {} : { minutes: after }),
      },
      {
        onSuccess: (out) => {
          if (!out.started) {
            setRefused(out.reason === undefined ? 'It didn’t start.' : REFUSED[out.reason])
          }
        },
      },
    )
  }
  return (
    <div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))',
          gap: 8,
        }}
      >
        {EFFECTS.map((e) => (
          <EffectCard
            key={e.id}
            info={e}
            chosen={e.id === chosen}
            running={running?.effect === e.id}
            speed={speed}
            theme={e.needsTheme ? driftTheme : undefined}
            room={room}
            onChoose={() => {
              setChosen(e.id)
              setRefused(null)
              start.reset()
              stop.reset()
            }}
          />
        ))}
      </div>
      {info !== undefined && (
        <div
          role="group"
          aria-label={`${info.name} options`}
          style={{
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 10,
            marginTop: 12,
            padding: 10,
            borderRadius: 12,
            background: 'var(--wb-track)',
            border: '1px solid var(--wb-card-border)',
          }}
        >
          <div role="group" aria-label="Speed" style={{ display: 'flex', gap: 4 }}>
            {SPEEDS.map((s) => (
              <Button
                key={s}
                aria-pressed={speed === s}
                style={speed === s ? pressed : unpressed}
                onClick={() => {
                  setSpeed(s)
                }}
              >
                {SPEED_WORD[s]}
              </Button>
            ))}
          </div>
          {info.needsTheme && (
            <select
              aria-label="Theme to drift"
              value={driftTheme?.id ?? ''}
              onChange={(e) => {
                setThemeId(e.currentTarget.value)
              }}
              style={select}
            >
              {drifts.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          )}
          {info.once ? (
            <label
              style={{ ...muted, display: 'flex', alignItems: 'center', gap: 8, minWidth: 180 }}
            >
              <span style={{ flex: 'none' }}>
                Over <Num>{`${String(sunrise)} min`}</Num>
              </span>
              <Slider
                label="Sunrise length"
                min={5}
                max={60}
                step={5}
                value={sunrise}
                onChange={setSunrise}
              />
            </label>
          ) : (
            <select
              aria-label="Stop after"
              value={after === null ? '' : String(after)}
              onChange={(e) => {
                const v = e.currentTarget.value
                setAfter(v === '' ? null : Number(v))
              }}
              style={select}
            >
              <option value="">Runs until stopped</option>
              {STOP_AFTER.map(([m, words]) => (
                <option key={m} value={String(m)}>
                  Stop after {words}
                </option>
              ))}
            </select>
          )}
          {/* At the line's end, and still at the right when the options wrap. */}
          <div style={{ display: 'flex', gap: 6, marginLeft: 'auto' }}>
            {running !== undefined && (
              <Button
                disabled={stop.isPending}
                onClick={() => {
                  setRefused(null)
                  start.reset()
                  stop.mutate({ room: running.room, restore: true })
                }}
              >
                Stop
              </Button>
            )}
            <Button
              disabled={start.isPending}
              onClick={() => {
                go(info)
              }}
              title={`${info.name} on ${target.name}`}
            >
              {start.isPending ? '…' : 'Start'}
            </Button>
          </div>
        </div>
      )}
      {refused !== null && (
        <p role="alert" style={{ ...warn, margin: '8px 0 0' }}>
          {refused}
        </p>
      )}
      {failed !== null && (
        <p role="alert" style={{ ...warn, margin: '8px 0 0' }}>
          {failed.message}
        </p>
      )}
    </div>
  )
}

/**
 * The stage's line while an animation runs on its room or on every light: "Candle · running ·
 * until 9:40 PM", its strip moving beside it, and Stop.
 */
export function RunningLine(props: {
  effect: RunningEffect
  room: Room
  timeZone: string | undefined
}) {
  const { effect: e } = props
  const all = useThemes()
  const stop = useAction(stopEffect, { invalidates: [dashboard] })
  const info = EFFECTS.find((x) => x.id === e.effect)
  const theme = e.theme === null ? undefined : all.find((t) => t.id === e.theme)
  const until =
    e.endsAt === null
      ? null
      : new Date(e.endsAt).toLocaleTimeString('en-US', {
          hour: 'numeric',
          minute: '2-digit',
          ...(props.timeZone === undefined ? {} : { timeZone: props.timeZone }),
        })
  return (
    <div
      role="status"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        marginTop: 12,
        padding: '8px 10px',
        borderRadius: 10,
        background: 'var(--wb-track)',
        border: '1px solid var(--wb-card-border)',
      }}
    >
      <EffectStrip
        effect={e.effect}
        speed={e.speed}
        theme={theme}
        room={props.room}
        height={4}
        style={{ width: 44, flex: 'none' }}
      />
      <span style={{ ...cut, flex: 1, minWidth: 0, fontSize: 12 }}>
        <b>{info?.name ?? e.effect}</b>
        {theme !== undefined && ` · ${theme.name}`}
        {e.room === '0' && ' · every light'}
        {' · running'}
        {until !== null && (
          <span style={muted}>
            {' · until '}
            <Num>{until}</Num>
          </span>
        )}
      </span>
      <Button
        disabled={stop.isPending}
        onClick={() => {
          stop.mutate({ room: e.room, restore: true })
        }}
      >
        Stop
      </Button>
      {stop.error !== null && (
        <span role="alert" style={warn}>
          {stop.error.message}
        </span>
      )}
    </div>
  )
}
