// Quit That's products in a habit's settings (#1359), a section that saves itself as Research does:
// "Products" with how many of the 40 are offered, then a row a product, most used first: its name,
// its sizes with each size's figure in the habit's unit, where the figure came from ("source ↗",
// or "typed by you"), and a muted line with its potency and effects. A click opens the row in
// place; Save saves that product alone (quit-that.updateProduct), and a figure the owner changes
// is theirs from then on. "+ Add a product" adds one with the owner's own figures: adding never
// looks anything up. Archived products fold at the foot, each with Restore.
// A source's title and link come only from quit-that.catalog, which is no Claude tool; a link is
// shown only when it is https. Nothing is estimated here: a figure has a source or the owner's word.
import { useAction, useQuery } from '@silas/sdk/react'
import { Button } from '@silas/ui'
import { useEffect, useState, type CSSProperties, type KeyboardEvent } from 'react'
import type { z } from 'zod'
import {
  addProduct,
  archiveProduct,
  catalog,
  dashboard,
  MAX_EFFECTS,
  MAX_PRODUCTS,
  MAX_SIZES,
  restoreProduct,
  updated,
  updateProduct,
  type CatalogProduct,
} from '../contract.ts'

type Item = z.output<typeof CatalogProduct>
type UpdateInput = z.input<(typeof updateProduct)['input']>
type AddInput = z.input<(typeof addProduct)['input']>
type SizeInput = NonNullable<UpdateInput['sizes']>[number]

const muted: CSSProperties = { color: 'var(--wb-text-muted)', fontSize: 11, margin: '2px 0' }
const alert: CSSProperties = { ...muted, color: 'var(--wb-tone-warn-to)' }
const row: CSSProperties = { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }
const numberFace: CSSProperties = {
  fontFamily: 'var(--wb-font-number)',
  fontVariantNumeric: 'tabular-nums',
}
const field: CSSProperties = {
  padding: '5px 8px',
  borderRadius: 8,
  border: '1px solid var(--wb-control-border)',
  background: 'var(--wb-track)',
  color: 'var(--wb-text)',
  font: 'inherit',
  minWidth: 0,
}
const list: CSSProperties = {
  listStyle: 'none',
  margin: 0,
  padding: 0,
  background: 'var(--wb-card-bg)',
  border: '1px solid var(--wb-card-border)',
  borderRadius: 'var(--wb-card-radius)',
  overflow: 'hidden',
}
const line: CSSProperties = { ...row, padding: '6px 8px', cursor: 'pointer' }
const rowButton: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'baseline',
  gap: 8,
  flex: 1,
  minWidth: 0,
  padding: 0,
  border: 'none',
  background: 'none',
  color: 'inherit',
  font: 'inherit',
  textAlign: 'left',
  cursor: 'pointer',
}
const labelCol: CSSProperties = { ...muted, width: 76, flex: 'none', margin: 0 }

/** A size or a figure as the owner typed it: three decimals at most, no trailing zeros. */
export const num = (n: number) => String(Math.round(n * 1000) / 1000)

/** "12 oz", or "1 session" for a size with a name. */
const sizeName = (s: Item['sizes'][number], sizeUnit: string) =>
  s.name === null ? `${num(s.size)} ${sizeUnit}` : `1 ${s.name}`

/** "12 oz 120 mg · 20 oz 200 mg": each size with its figure in the habit's unit. */
const figuresText = (p: Item, unit: string | null) =>
  p.sizes
    .map((s) => `${sizeName(s, p.sizeUnit)} ${num(s.dose)}${unit === null ? '' : ` ${unit}`}`)
    .join(' · ')

/** The muted line under a row: "potency 78% · calm, slow"; null with neither. */
const notesText = (p: Item) => {
  const parts = [
    p.potencyPercent === null ? null : `potency ${num(p.potencyPercent)}%`,
    p.effects,
  ].filter((t) => t !== null && t !== '')
  return parts.length === 0 ? null : parts.join(' · ')
}

/**
 * A source's link, only when it is https. A figure the owner changed keeps its source, for
 * reference only.
 */
const httpsOf = (p: Item): string | null => {
  const url = p.source?.url ?? null
  return url?.startsWith('https://') === true ? url : null
}

/** "example.com" for a link; the link itself when it doesn't parse. */
const hostOf = (url: string) => {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

const splitNames = (text: string) =>
  text
    .split(',')
    .map((a) => a.trim())
    .filter((a) => a !== '')

/**
 * Where a product's figure came from: its source's link, or the owner; a figure the owner changed
 * says "typed by you" and keeps its source's link beside it, for reference (#1359).
 */
function Provenance({ item }: { item: Item }) {
  const url = httpsOf(item)
  const link =
    url === null ? null : (
      <a
        href={url}
        target="_blank"
        rel="noreferrer noopener"
        title={item.source?.title ?? undefined}
        style={{ fontSize: 11 }}
        onClick={(e) => {
          // The link opens the source, not the row.
          e.stopPropagation()
        }}
      >
        source ↗
      </a>
    )
  if (item.basis === 'sourced') {
    return link ?? <span style={{ ...muted, margin: 0 }}>source</span>
  }
  return (
    <>
      <span style={{ ...muted, margin: 0 }}>typed by you</span>
      {link}
    </>
  )
}

/** A size line as the form edits it: "12 oz", its own figure ('' when scaled), its name kept. */
interface SizeDraft {
  text: string
  name: string | null
  figure: string
  /** The figure it opened with, and whether that was the size's own. */
  was: string
  own: boolean
  /**
   * The size as stored, and its text when the form opened; null for a new size. A text or a
   * figure left as it opened sends these, never the thousandths num() shows.
   */
  kept: { text: string; size: number; dose: number } | null
}
interface Draft {
  name: string
  aliases: string
  sizes: SizeDraft[]
  potency: string
  effects: string
}

const EMPTY_SIZE: SizeDraft = {
  text: '',
  name: null,
  figure: '',
  was: '',
  own: false,
  kept: null,
}
const EMPTY: Draft = { name: '', aliases: '', sizes: [EMPTY_SIZE], potency: '', effects: '' }

/**
 * A product as its form opens: the default size's figure is the product's own when its doses are
 * given directly; any other size shows a figure only when it has its own, else it is scaled.
 */
function draftOf(p: Item): Draft {
  return {
    name: p.name,
    aliases: p.aliases.join(', '),
    sizes: p.sizes.map((s, i) => {
      const figure = (i === 0 && p.potencyPercent === null) || s.ownDose ? num(s.dose) : ''
      const text = `${num(s.size)} ${p.sizeUnit}`
      return {
        text,
        name: s.name,
        figure,
        was: figure,
        own: s.ownDose,
        kept: { text, size: s.size, dose: s.dose },
      }
    }),
    potency: p.potencyPercent === null ? '' : num(p.potencyPercent),
    effects: p.effects ?? '',
  }
}

/** "12 oz" as a number and a unit (none when only a number is typed); null when unreadable. */
function readSize(text: string): { size: number; unit: string | null } | null {
  const m = /^\s*(\d*\.?\d+)\s*(\S.*?)?\s*$/.exec(text)
  if (m === null) return null
  const size = Number(m[1])
  if (!(size > 0)) return null
  return { size, unit: m[2] ?? null }
}

const POTENCY_RANGE = 'Potency is a number over 0 and at most 100.'

/** A typed potency, or null when empty; NaN when it isn't one. */
const potencyOf = (text: string): number | null => (text.trim() === '' ? null : Number(text))
const potencyOk = (text: string) => {
  const p = potencyOf(text)
  return p === null || (p > 0 && p <= 100)
}

type Built<T> = { input: T } | { problem: string }

/** The sizes and figures a draft gives, in a size unit; or what is wrong with them. */
function readFigures(
  draft: Draft,
  sizeUnit: string | null,
): Built<{
  sizeUnit: string
  sizes: { size: number; name: string | null }[]
  figures: (number | null)[]
}> {
  const read = draft.sizes.map((s) => {
    const r = readSize(s.text)
    return r !== null && s.kept !== null && s.text === s.kept.text ? { ...r, size: s.kept.size } : r
  })
  if (read.some((r) => r === null)) {
    return { problem: 'Give each size as a number and its unit, such as 12 oz.' }
  }
  const sizes = read.filter((r) => r !== null)
  const unit = sizeUnit ?? sizes.find((s) => s.unit !== null)?.unit ?? 'piece'
  if (sizes.some((s) => s.unit !== null && s.unit.toLowerCase() !== unit.toLowerCase())) {
    return { problem: sizeUnit === null ? 'Give every size in one unit.' : `Sizes are in ${unit}.` }
  }
  const figures = draft.sizes.map((s) => {
    if (s.figure.trim() === '') return null
    return s.kept !== null && s.figure === s.was ? s.kept.dose : Number(s.figure)
  })
  if (figures.some((f) => f !== null && !(f > 0))) return { problem: 'Each figure is above 0.' }
  return {
    input: {
      sizeUnit: unit,
      sizes: sizes.map((s, i) => ({ size: s.size, name: draft.sizes[i]?.name ?? null })),
      figures,
    },
  }
}

/** A size as an action takes it: its name and its own dose only when it has them. */
const sizeInput = (s: { size: number; name: string | null }, dose: number | null): SizeInput => ({
  size: s.size,
  ...(s.name === null ? {} : { name: s.name }),
  ...(dose === null ? {} : { dose }),
})

/**
 * What Save sends for a changed product: only what the owner changed since the form opened on `p`;
 * or what is wrong.
 */
function changes(p: Item, draft: Draft): Built<UpdateInput> {
  const read = readFigures(draft, p.sizeUnit)
  if ('problem' in read) return read
  const { sizes, figures } = read.input
  const input: UpdateInput = { product: String(p.id) }
  const name = draft.name.trim()
  if (name !== p.name) input.name = name
  const aliases = splitNames(draft.aliases)
  if (JSON.stringify(aliases) !== JSON.stringify(p.aliases)) input.aliases = aliases
  // A potency left as it opened is the stored one, not the thousandths shown.
  const potency =
    p.potencyPercent !== null && draft.potency === num(p.potencyPercent)
      ? p.potencyPercent
      : potencyOf(draft.potency)
  const first = draft.sizes[0] ?? EMPTY_SIZE
  // Each size's own dose: past the default size, any figure typed; the default size's only
  // beside a potency, and only when it was its own or the owner typed a new one.
  const own = figures.map((f, i) => {
    if (i > 0 || f === null) return f
    return potency !== null && (first.own || first.figure !== first.was) ? f : null
  })
  if (potency === null) {
    const dose = figures[0] ?? null
    if (dose === null) return { problem: "Give the first size's figure, or a potency." }
    // The product's dose: sent when its figure, its default size or the way it is figured changed.
    if (
      p.potencyPercent !== null ||
      first.figure !== first.was ||
      sizes[0]?.size !== p.sizes[0]?.size
    ) {
      input.dose = dose
    }
  } else if (potency !== p.potencyPercent) {
    input.potencyPercent = potency
  }
  const next = sizes.map((s, i) => sizeInput(s, own[i] ?? null))
  const before = p.sizes.map((s) => sizeInput(s, s.ownDose ? s.dose : null))
  if (JSON.stringify(next) !== JSON.stringify(before)) input.sizes = next
  const effects = draft.effects.trim()
  if (effects !== (p.effects ?? '')) input.effects = effects === '' ? null : effects
  return { input }
}

/** What Save sends for a new product, in the owner's own figures; or what is wrong. */
function addition(habitId: string, draft: Draft): Built<AddInput> {
  const read = readFigures(draft, null)
  if ('problem' in read) return read
  const { sizeUnit, sizes, figures } = read.input
  const potency = potencyOf(draft.potency)
  const dose = figures[0] ?? null
  if (potency === null && dose === null) {
    return { problem: "Give the first size's figure, or a potency." }
  }
  const aliases = splitNames(draft.aliases)
  const effects = draft.effects.trim()
  return {
    input: {
      habit: habitId,
      name: draft.name.trim(),
      ...(aliases.length === 0 ? {} : { aliases }),
      sizeUnit,
      // With a dose the default size's figure is the product's; beside a potency, its own.
      sizes: sizes.map((s, i) =>
        sizeInput(s, i === 0 && potency === null ? null : (figures[i] ?? null)),
      ),
      ...(potency === null ? { dose: dose ?? 0 } : { potencyPercent: potency }),
      ...(effects === '' ? {} : { effects }),
    },
  }
}

interface FormProps {
  /** The product being changed; none for a new one. */
  item: Item | null
  habitId: string
  unit: string | null
  onClose: () => void
}

/** A product's fields, open in place: Save (the one blue button), Cancel and Archive. */
function ProductForm({ item, habitId, unit, onClose }: FormProps) {
  const invalidates = [catalog, dashboard]
  const add = useAction(addProduct, { invalidates })
  const change = useAction(updateProduct, { invalidates })
  const archive = useAction(archiveProduct, { invalidates })
  const [draft, setDraft] = useState<Draft>(() => (item === null ? EMPTY : draftOf(item)))
  // The product as the form opened on it. Save sends only what the owner changed here, so what
  // changed elsewhere meanwhile (Silas) stays.
  const [opened] = useState(item)
  const [problem, setProblem] = useState<string | null>(null)
  const busy = add.isPending || change.isPending || archive.isPending
  const okPotency = potencyOk(draft.potency)
  const setSize = (i: number, patch: Partial<SizeDraft>) => {
    setDraft((d) => ({ ...d, sizes: d.sizes.map((s, j) => (j === i ? { ...s, ...patch } : s)) }))
  }
  const failed = (err: Error) => {
    setProblem(err.message)
  }
  const save = () => {
    setProblem(null)
    if (item === null) {
      const built = addition(habitId, draft)
      if ('problem' in built) {
        setProblem(built.problem)
        return
      }
      add.mutate(built.input, { onSuccess: onClose, onError: failed })
      return
    }
    const built = changes(opened ?? item, draft)
    if ('problem' in built) {
      setProblem(built.problem)
      return
    }
    if (Object.keys(built.input).length === 1) {
      onClose()
      return
    }
    change.mutate(built.input, { onSuccess: onClose, onError: failed })
  }
  const label = (text: string) => <span style={labelCol}>{text}</span>
  const url = item === null ? null : httpsOf(item)
  return (
    <div
      role="group"
      aria-label={item === null ? 'New product' : `Change ${item.name}`}
      style={{ display: 'grid', gap: 4, padding: '4px 8px 8px' }}
    >
      <label style={row}>
        {label('Name')}
        <input
          aria-label="Product name"
          maxLength={40}
          value={draft.name}
          style={{ ...field, flex: 1 }}
          onChange={(e) => {
            const name = e.currentTarget.value
            setDraft((d) => ({ ...d, name }))
          }}
        />
      </label>
      <label style={row}>
        {label('Other names')}
        <input
          aria-label="Other names"
          placeholder="comma-separated"
          value={draft.aliases}
          style={{ ...field, flex: 1 }}
          onChange={(e) => {
            const aliases = e.currentTarget.value
            setDraft((d) => ({ ...d, aliases }))
          }}
        />
      </label>
      <div style={{ ...row, alignItems: 'flex-start', flexWrap: 'nowrap' }}>
        {label('Sizes')}
        <div style={{ display: 'grid', gap: 4, minWidth: 0 }}>
          {draft.sizes.map((s, i) => {
            const n = String(i + 1)
            const scaled = s.figure.trim() === '' && (i > 0 || draft.potency.trim() !== '')
            return (
              <div key={i} style={row}>
                <input
                  aria-label={`Size ${n}`}
                  placeholder="12 oz"
                  value={s.text}
                  style={{ ...field, ...numberFace, width: 64 }}
                  onChange={(e) => {
                    setSize(i, { text: e.currentTarget.value })
                  }}
                />
                <input
                  aria-label={`Size ${n} figure`}
                  type="number"
                  min={0}
                  step="any"
                  value={s.figure}
                  style={{ ...field, ...numberFace, width: 56 }}
                  onChange={(e) => {
                    setSize(i, { figure: e.currentTarget.value })
                  }}
                />
                {unit !== null && <span style={{ ...muted, margin: 0 }}>{unit}</span>}
                {s.name !== null && <span style={{ ...muted, margin: 0 }}>{s.name}</span>}
                {scaled && <span style={{ ...muted, margin: 0 }}>scaled</span>}
                {i > 0 && (
                  <Button
                    aria-label={`Remove size ${n}`}
                    onClick={() => {
                      setDraft((d) => ({ ...d, sizes: d.sizes.filter((_, j) => j !== i) }))
                    }}
                  >
                    ✕
                  </Button>
                )}
              </div>
            )
          })}
          {draft.sizes.length < MAX_SIZES && (
            <div>
              <Button
                onClick={() => {
                  setDraft((d) => ({ ...d, sizes: [...d.sizes, EMPTY_SIZE] }))
                }}
              >
                + Size
              </Button>
            </div>
          )}
        </div>
      </div>
      <label style={row}>
        {label('Potency %')}
        <input
          aria-label="Potency %"
          type="number"
          min={0}
          max={100}
          step="any"
          value={draft.potency}
          style={{ ...field, ...numberFace, width: 64 }}
          onChange={(e) => {
            const potency = e.currentTarget.value
            setDraft((d) => ({ ...d, potency }))
          }}
        />
        <span style={{ ...muted, margin: 0 }}>optional</span>
      </label>
      <label style={row}>
        {label('Effects')}
        <input
          aria-label="Effects"
          maxLength={MAX_EFFECTS}
          value={draft.effects}
          style={{ ...field, flex: 1 }}
          onChange={(e) => {
            const effects = e.currentTarget.value
            setDraft((d) => ({ ...d, effects }))
          }}
        />
      </label>
      {item?.source != null && (
        <div style={row}>
          {label('Source')}
          {url === null ? (
            <span style={{ ...muted, margin: 0 }}>
              {item.source.title ?? hostOf(item.source.url)}
            </span>
          ) : (
            <a href={url} target="_blank" rel="noreferrer noopener" style={{ fontSize: 11 }}>
              {hostOf(url)} ↗
            </a>
          )}
        </div>
      )}
      {!okPotency && (
        <p role="alert" style={alert}>
          {POTENCY_RANGE}
        </p>
      )}
      {problem !== null && (
        <p role="alert" style={alert}>
          {problem}
        </p>
      )}
      <div style={row}>
        <Button
          variant="primary"
          disabled={busy || !okPotency || draft.name.trim() === ''}
          onClick={save}
        >
          Save
        </Button>
        <Button onClick={onClose}>Cancel</Button>
        {item !== null && (
          <Button
            disabled={busy}
            onClick={() => {
              archive.mutate({ product: String(item.id) }, { onSuccess: onClose, onError: failed })
            }}
          >
            Archive
          </Button>
        )}
      </div>
    </div>
  )
}

/** One product's row: a click opens it in place. */
function ProductRow({
  item,
  unit,
  open,
  onToggle,
}: {
  item: Item
  unit: string | null
  open: boolean
  onToggle: () => void
}) {
  const notes = notesText(item)
  const figures = figuresText(item, unit)
  return (
    // The row's button names it for the keyboard; a click anywhere on the row opens it, as the
    // button's own click reaches the row too.
    <div style={line} onClick={onToggle}>
      <button
        type="button"
        aria-expanded={open}
        aria-label={`${item.name}: ${figures}`}
        style={rowButton}
      >
        <span style={{ fontWeight: 600 }}>{item.name}</span>
        <span style={{ ...numberFace, fontSize: 12 }}>{figures}</span>
      </button>
      <Provenance item={item} />
      <span aria-hidden style={{ color: 'var(--wb-text-muted)' }}>
        {open ? '⌄' : '›'}
      </span>
      {notes !== null && <span style={{ ...muted, flexBasis: '100%', margin: 0 }}>{notes}</span>}
    </div>
  )
}

/** Enter in a product's field doesn't send the habit's settings form round it. */
const holdEnter = (e: KeyboardEvent) => {
  if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault()
}

/**
 * A habit's products, in its settings after Amounts. `onEditing` says while a product is open or
 * being added, so the settings' own Save steps back: a view has one blue button.
 */
export function Products({
  habit,
  onEditing,
}: {
  habit: { id: string; amountUnit: string | null }
  onEditing?: (editing: boolean) => void
}) {
  const q = useQuery(catalog, { habit: habit.id }, { refreshOn: [updated] })
  const restore = useAction(restoreProduct, { invalidates: [catalog, dashboard] })
  const [open, setOpen] = useState<number | 'new' | null>(null)
  useEffect(() => {
    onEditing?.(open !== null)
  }, [open, onEditing])
  const items = q.data?.products ?? []
  // Most used first; the owner's order among equals.
  const active = items
    .filter((p) => p.archivedAt === null)
    .sort((a, b) => b.uses30 - a.uses30 || a.sort - b.sort)
  const archived = items.filter((p) => p.archivedAt !== null)
  const unit = habit.amountUnit
  const close = () => {
    setOpen(null)
  }
  return (
    <section aria-label="Products" onKeyDown={holdEnter} style={{ margin: '6px 0' }}>
      <div style={{ ...row, justifyContent: 'space-between', margin: '8px 0 4px' }}>
        <span style={{ fontWeight: 600 }}>Products</span>
        {q.data !== undefined && (
          <span style={{ ...muted, ...numberFace, margin: 0 }}>
            {active.length} of {MAX_PRODUCTS}
          </span>
        )}
      </div>
      {q.error !== null && <p role="alert">{q.error.message}</p>}
      {restore.error !== null && (
        <p role="alert" style={alert}>
          {restore.error.message}
        </p>
      )}
      {q.data !== undefined && active.length === 0 && <p style={muted}>No products yet.</p>}
      {active.length > 0 && (
        <ul aria-label="Your products" style={list}>
          {active.map((p, i) => (
            <li
              key={p.id}
              aria-label={p.name}
              style={i === 0 ? undefined : { borderTop: '1px solid var(--wb-card-border)' }}
            >
              <ProductRow
                item={p}
                unit={unit}
                open={open === p.id}
                onToggle={() => {
                  setOpen((o) => (o === p.id ? null : p.id))
                }}
              />
              {open === p.id && (
                <ProductForm item={p} habitId={habit.id} unit={unit} onClose={close} />
              )}
            </li>
          ))}
        </ul>
      )}
      {q.data !== undefined &&
        (open === 'new' ? (
          <div style={{ ...list, marginTop: 6 }}>
            <ProductForm item={null} habitId={habit.id} unit={unit} onClose={close} />
          </div>
        ) : active.length >= MAX_PRODUCTS ? (
          <p style={muted}>{MAX_PRODUCTS} products at most: archive one first.</p>
        ) : (
          <div style={{ marginTop: 6 }}>
            <Button
              onClick={() => {
                setOpen('new')
              }}
            >
              + Add a product
            </Button>
          </div>
        ))}
      {archived.length > 0 && (
        <details style={{ marginTop: 6 }}>
          <summary style={muted}>Archived ({archived.length})</summary>
          <ul aria-label="Archived products" style={{ ...list, background: 'none' }}>
            {archived.map((p, i) => (
              <li
                key={p.id}
                aria-label={p.name}
                style={{
                  ...row,
                  padding: '6px 8px',
                  justifyContent: 'space-between',
                  ...(i === 0 ? {} : { borderTop: '1px solid var(--wb-card-border)' }),
                }}
              >
                <span style={{ minWidth: 0 }}>
                  {p.name} <span style={{ ...numberFace, ...muted }}>{figuresText(p, unit)}</span>
                </span>
                <Button
                  aria-label={`Restore ${p.name}`}
                  disabled={restore.isPending}
                  onClick={() => {
                    restore.mutate({ product: String(p.id) })
                  }}
                >
                  Restore
                </Button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}
