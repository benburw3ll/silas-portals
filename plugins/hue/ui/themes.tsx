// Light themes in the widget (#938): a row of swatch chips in an opened room of the narrow body,
// and the studio's Themes panel, with its cards, the room's look saved as a theme of the owner's
// own and their delete. The theme's colours are content: its swatch glows in them.
import { useAction, useQuery } from '@silas/sdk/react'
import { Button, Num } from '@silas/ui'
import { useState, type CSSProperties } from 'react'
import {
  applyTheme,
  dashboard,
  deleteTheme,
  saveTheme,
  themes,
  type Room,
  type Theme,
} from '../contract.ts'
import { BUILT_IN_THEMES } from '../presets.ts'
import {
  colourName,
  cut,
  glow,
  kelvinColour,
  muted,
  percent,
  plain,
  themePaint,
  useFocusRing,
  warn,
  WHITE_NAMES,
} from './shared.tsx'

/** Where a theme or an animation goes: the selected room, or every light (room "0"). */
export interface Target {
  id: string
  /** "Den", or "every light". */
  name: string
}

/** Every theme, built-ins first; the built-ins alone until core answers. */
export function useThemes(): readonly Theme[] {
  const list = useQuery(themes, {})
  return list.data?.themes ?? BUILT_IN_THEMES
}

/** What a theme's card says beside its name: "2700 K" for whites, else its brightness. */
const themeNote = (t: Theme) =>
  t.colors.length === 0 ? `${String(t.kelvin)} K` : `${String(t.brightness)}%`

/** One theme as a round swatch chip, for the narrow body's Themes row. */
function ThemeChip(props: { theme: Theme; disabled: boolean; onApply: () => void }) {
  const { theme: t } = props
  const ring = useFocusRing()
  const first = t.colors[0] ?? kelvinColour(t.kelvin)
  return (
    <button
      type="button"
      aria-label={`${t.name} theme`}
      title={`${t.name} · ${themeNote(t)}`}
      disabled={props.disabled}
      onClick={props.onApply}
      {...ring.focus}
      style={{
        ...plain,
        display: 'grid',
        placeItems: 'center',
        width: 28,
        height: 28,
        borderRadius: 14,
        cursor: props.disabled ? 'default' : 'pointer',
        ...ring.ring,
      }}
    >
      <span
        aria-hidden
        style={{
          width: 20,
          height: 20,
          borderRadius: 10,
          boxSizing: 'border-box',
          border: '1px solid var(--wb-control-border)',
          background: themePaint(t, '135deg'),
          boxShadow: `0 0 8px ${glow(first, 45)}`,
        }}
      />
    </button>
  )
}

/** The narrow body's Themes row: a chip a theme, a click paints the room in it. */
export function ThemeChips({ room }: { room: Room }) {
  const all = useThemes()
  const paint = useAction(applyTheme, { invalidates: [dashboard] })
  return (
    <>
      <div style={{ ...muted, fontWeight: 600, margin: '10px 2px 4px' }}>THEMES</div>
      <div
        role="group"
        aria-label={`Themes for ${room.name}`}
        style={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}
      >
        {all.map((t) => (
          <ThemeChip
            key={t.id}
            theme={t}
            disabled={paint.isPending}
            onApply={() => {
              paint.mutate({ room: room.id, theme: t.id })
            }}
          />
        ))}
      </div>
      {paint.error !== null && (
        <p role="alert" style={{ ...warn, margin: '4px 2px 0' }}>
          {paint.error.message}
        </p>
      )}
    </>
  )
}

/** A theme's bar on its card: the gradient, with a soft glow in its first colour. */
function bar(t: Theme, height: number): CSSProperties {
  const first = t.colors[0] ?? kelvinColour(t.kelvin)
  return {
    display: 'block',
    height,
    borderRadius: 8,
    background: themePaint(t),
    boxShadow: `0 6px 18px -8px ${glow(first, 70)}`,
  }
}

/**
 * The look a room's lit lights make now, as a theme: their distinct colours (the colour bulbs',
 * up to six; none when they all show whites, so it saves as a white), their average white in
 * kelvin and the room's brightness. Null while nothing in it is lit.
 */
export function roomLook(r: Room): Pick<Theme, 'colors' | 'kelvin' | 'brightness'> | null {
  const lit = r.lights.filter((l) => l.on && l.reachable)
  if (lit.length === 0) return null
  const colours = [
    ...new Set(lit.flatMap((l) => (l.kind === 'color' && l.color !== null ? [l.color] : []))),
  ]
  const whites = colours.every((c) => WHITE_NAMES.has(colourName(c)))
  const mireds = lit.flatMap((l) => (l.ctNow !== null && l.ctNow > 0 ? [l.ctNow] : []))
  const kelvin =
    mireds.length === 0
      ? 2700
      : Math.round(mireds.reduce((n, m) => n + 1e6 / m, 0) / mireds.length / 100) * 100
  return {
    colors: whites ? [] : colours.slice(0, 6),
    kelvin: Math.max(2000, Math.min(6500, kelvin)),
    brightness: r.bri === null ? 100 : Math.min(100, percent(r.bri)),
  }
}

function ThemeCard(props: {
  theme: Theme
  target: Target
  busy: boolean
  onApply: () => void
  onDelete: () => void
}) {
  const { theme: t } = props
  const ring = useFocusRing()
  const [confirming, setConfirming] = useState(false)
  return (
    <div style={{ position: 'relative', minWidth: 0 }}>
      <button
        type="button"
        aria-label={t.name}
        title={`${t.name} on ${props.target.name}`}
        disabled={props.busy}
        onClick={props.onApply}
        {...ring.focus}
        style={{
          ...plain,
          display: 'block',
          width: '100%',
          padding: 8,
          borderRadius: 12,
          background: 'var(--wb-card-bg)',
          border: '1px solid var(--wb-card-border)',
          cursor: props.busy ? 'progress' : 'pointer',
          ...ring.ring,
        }}
      >
        <span aria-hidden style={bar(t, 30)} />
        <span style={{ display: 'flex', alignItems: 'baseline', gap: 6, marginTop: 8 }}>
          <span style={{ ...cut, flex: 1, minWidth: 0, fontSize: 13, fontWeight: 600 }}>
            {t.name}
          </span>
          <span style={muted}>
            <Num>{themeNote(t)}</Num>
          </span>
        </span>
      </button>
      {!t.builtIn && !confirming && (
        <button
          type="button"
          aria-label={`Delete ${t.name}`}
          title="Delete"
          onClick={() => {
            setConfirming(true)
          }}
          style={{
            ...plain,
            position: 'absolute',
            top: 12,
            right: 12,
            display: 'grid',
            placeItems: 'center',
            width: 22,
            height: 22,
            borderRadius: 11,
            fontSize: 13,
            lineHeight: 1,
            color: 'var(--wb-text-secondary)',
            background: 'var(--wb-track)',
          }}
        >
          ×
        </button>
      )}
      {confirming && (
        <div
          role="group"
          aria-label={`Delete ${t.name}?`}
          style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, flexWrap: 'wrap' }}
        >
          <span style={{ ...muted, flex: 1 }}>Delete it?</span>
          <Button
            onClick={() => {
              setConfirming(false)
              props.onDelete()
            }}
          >
            Delete
          </Button>
          <Button
            onClick={() => {
              setConfirming(false)
            }}
          >
            Keep
          </Button>
        </div>
      )}
    </div>
  )
}

/** "Save this room's look": its lit lights' colours, white and brightness as a new theme. */
function SaveLook({ room }: { room: Room }) {
  const save = useAction(saveTheme, { invalidates: [themes] })
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [saved, setSaved] = useState<string | null>(null)
  const ring = useFocusRing()
  const look = roomLook(room)
  const preview: Theme | null =
    look === null ? null : { id: 'preview', name: '', builtIn: false, ...look }
  const go = () => {
    const n = name.trim()
    if (look === null || n === '' || save.isPending) return
    save.mutate(
      { name: n, ...look },
      {
        onSuccess: (out) => {
          setSaved(out.theme.name)
          setName('')
          setOpen(false)
        },
      },
    )
  }
  return (
    <div style={{ marginTop: 12 }}>
      <button
        type="button"
        aria-expanded={open}
        {...ring.focus}
        onClick={() => {
          setOpen(!open)
          setSaved(null)
        }}
        style={{ ...plain, ...muted, fontWeight: 600, borderRadius: 6, ...ring.ring }}
      >
        <span aria-hidden>{open ? '▾' : '▸'}</span> Save this room’s look
      </button>
      {saved !== null && !open && (
        <span style={{ ...muted, marginLeft: 8 }}>Saved as {saved}.</span>
      )}
      {open && (
        <div style={{ marginTop: 8 }}>
          {preview === null ? (
            <p style={{ ...muted, margin: 0 }}>Turn a light on in {room.name} to save its look.</p>
          ) : (
            <form
              style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}
              onSubmit={(e) => {
                e.preventDefault()
                go()
              }}
            >
              <span aria-hidden style={{ ...bar(preview, 22), width: 64, flex: 'none' }} />
              <span style={{ ...muted, flex: 'none' }}>
                {preview.colors.length === 0 ? (
                  <Num>{`${String(preview.kelvin)} K`}</Num>
                ) : (
                  <>
                    <Num>{preview.colors.length}</Num>
                    {preview.colors.length === 1 ? ' colour' : ' colours'}
                  </>
                )}
                {' · '}
                <Num>{`${String(preview.brightness)}%`}</Num>
              </span>
              <input
                aria-label="Theme name"
                placeholder="Name"
                value={name}
                maxLength={40}
                onChange={(e) => {
                  setName(e.currentTarget.value)
                }}
                style={{
                  flex: '1 1 120px',
                  minWidth: 0,
                  padding: '6px 10px',
                  borderRadius: 10,
                  border: '1px solid var(--wb-control-border)',
                  background: 'var(--wb-track)',
                  color: 'var(--wb-text)',
                  font: 'inherit',
                }}
              />
              <Button type="submit" disabled={save.isPending || name.trim() === ''}>
                {save.isPending ? '…' : 'Save'}
              </Button>
            </form>
          )}
          {save.error !== null && (
            <p role="alert" style={{ ...warn, margin: '6px 0 0' }}>
              {save.error.message}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * The studio's Themes panel: a card a theme, a click paints the target in it; the owner's own
 * themes have a delete behind an inline confirm; the room's look saves as a new one.
 */
export function ThemesPanel({ room, target }: { room: Room; target: Target }) {
  const all = useThemes()
  const paint = useAction(applyTheme, { invalidates: [dashboard] })
  const drop = useAction(deleteTheme, { invalidates: [themes] })
  const failed = paint.error ?? drop.error
  return (
    <div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))',
          gap: 8,
        }}
      >
        {all.map((t) => (
          <ThemeCard
            key={t.id}
            theme={t}
            target={target}
            busy={paint.isPending}
            onApply={() => {
              paint.mutate({ room: target.id, theme: t.id })
            }}
            onDelete={() => {
              drop.mutate({ id: t.id })
            }}
          />
        ))}
      </div>
      {failed !== null && (
        <p role="alert" style={{ ...warn, margin: '8px 0 0' }}>
          {failed.message}
        </p>
      )}
      <SaveLook room={room} />
    </div>
  )
}
