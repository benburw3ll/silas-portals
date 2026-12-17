// The hub's Memory page (#152, ADR-0076): what Silas keeps, grouped by portal, each fact with
// where it came from, how sure Silas is now, when it was last confirmed, its pin and whether it
// has gone stale. The owner adds, edits, moves, reclasses, pins, confirms and forgets facts here,
// forgets them all (typed to confirm) and downloads them as JSON. "Turn about me into facts"
// splits the profile's text locally, with no AI, and saves only the pieces the owner keeps.
// Every call is in memoryApi.ts.
import { useMutation } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { Button, Card, Chip, Toggle } from '@silas/ui'
import { useEffect, useState } from 'react'
import { ABOUT_ME_LINE, ABOUT_ME_SWITCH } from './aboutMe.ts'
import { Plugins, Profile, useCoreGet } from './api.ts'
import styles from './Hub.module.css'
import { LoadLine } from './LoadLine.tsx'
import {
  downloadFile,
  GENERAL,
  MAX_PINNED,
  MAX_TEXT,
  MEMORY_CLASSES,
  MEMORY_SOURCES,
  type MemoryFact,
  type MemoryFilter,
  type SaveFile,
  useAboutMeConverted,
  useAboutMeSend,
  useMemoryCalls,
  useMemoryFacts,
} from './memoryApi.ts'
import own from './MemoryPage.module.css'
import { pageHref } from './route.ts'

/** Where a fact came from, in words. */
const SOURCE: Record<string, string> = {
  owner: 'Added by you',
  chat: 'Told in a chat',
  'nudge-stats': 'From nudge stats',
  'weekly-review': 'From the weekly review',
}
const sourceWord = (s: string) => SOURCE[s] ?? s

const CLASS: Record<string, string> = {
  general: 'General',
  health: 'Health',
  finance: 'Finance',
  media: 'Media',
}
const classWord = (c: string) => CLASS[c] ?? c

/** The Show filter: everything, or by pin or by age (a pinned fact never goes stale). */
type Show = 'all' | 'pinned' | 'unpinned' | 'stale' | 'fresh'
const SHOW: Record<Show, { label: string; filter: Pick<MemoryFilter, 'pinned' | 'stale'> }> = {
  all: { label: 'All facts', filter: {} },
  pinned: { label: 'Pinned', filter: { pinned: true } },
  unpinned: { label: 'Not pinned', filter: { pinned: false } },
  stale: { label: 'Stale', filter: { stale: true } },
  fresh: { label: 'Not stale', filter: { stale: false } },
}

/** The word the owner types to forget every fact. */
const FORGET_ALL_WORDS = 'forget all'

const dateOf = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

/**
 * "About me" in pieces (#150): each line, then each sentence of it, with list marks taken off.
 * Local and plain, with no AI: the owner edits, drops and pins the pieces before anything saves.
 */
export function aboutMePieces(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*•·]|\d+[.)])\s+/, ''))
    .flatMap((line) => line.split(/(?<=[.!?])\s+(?=\S)/))
    .map((piece) => piece.trim())
    .filter((piece) => piece !== '')
}

/** A portal's name, and the order the groups and pickers go in: General first, then by name. */
function usePortalNames() {
  const plugins = useCoreGet('/v1/plugins', Plugins)
  const names = new Map((plugins.data?.plugins ?? []).map((p) => [p.id, p.name]))
  const nameOf = (id: string) => (id === GENERAL ? 'General' : (names.get(id) ?? id))
  const order = (a: string, b: string) =>
    a === GENERAL ? -1 : b === GENERAL ? 1 : nameOf(a).localeCompare(nameOf(b))
  /** Where a fact may be filed: General, then every portal that runs. */
  const choices = [GENERAL, ...[...names.keys()].sort(order)]
  return { nameOf, order, choices }
}

type PortalNames = ReturnType<typeof usePortalNames>

/** A select of the places a fact may be filed, plus its own when that portal no longer runs. */
function PortalOptions({
  portals,
  current,
}: {
  portals: PortalNames
  current?: string | undefined
}) {
  const ids =
    current !== undefined && !portals.choices.includes(current)
      ? [...portals.choices, current]
      : portals.choices
  return ids.map((id) => (
    <option key={id} value={id}>
      {portals.nameOf(id)}
    </option>
  ))
}

const ClassOptions = () =>
  MEMORY_CLASSES.map((c) => (
    <option key={c} value={c}>
      {classWord(c)}
    </option>
  ))

export function MemoryPage({ save = downloadFile }: { save?: SaveFile }) {
  const portals = usePortalNames()
  const calls = useMemoryCalls()
  const [portal, setPortal] = useState('')
  const [source, setSource] = useState('')
  const [show, setShow] = useState<Show>('all')
  const [typed, setTyped] = useState('')
  const [q, setQ] = useState('')
  // The search waits for a pause in the typing, so core isn't asked once a key.
  useEffect(() => {
    const t = setTimeout(() => {
      setQ(typed)
    }, 250)
    return () => {
      clearTimeout(t)
    }
  }, [typed])
  const filter: MemoryFilter = {
    ...(portal === '' ? {} : { portal }),
    ...(source === '' ? {} : { source }),
    ...SHOW[show].filter,
    ...(q.trim() === '' ? {} : { q }),
  }
  const filtered = Object.keys(filter).length > 0
  const facts = useMemoryFacts(filter)
  const [notice, setNotice] = useState<string | null>(null)
  const exporting = useMutation({
    mutationFn: calls.exportAll,
    onSuccess: (data) => {
      // Named by the screen's own day of the export, not the UTC one.
      const d = new Date(data.exportedAt)
      const two = (n: number) => String(n).padStart(2, '0')
      const day = `${String(d.getFullYear())}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
      save(`silas-memory-${day}.json`, JSON.stringify(data, null, 2))
      setNotice(`Downloaded ${String(data.count)} ${data.count === 1 ? 'fact' : 'facts'}.`)
    },
  })
  const list = facts.data ?? []
  // Nothing kept and no filter set: no filter row and no Forget, and nothing to export.
  const none = facts.data !== undefined && list.length === 0 && !filtered
  const groups = [...new Set(list.map((f) => f.portal))]
    .sort(portals.order)
    .map((id) => ({ id, name: portals.nameOf(id), facts: list.filter((f) => f.portal === id) }))
  return (
    <div className={own.page}>
      <h1>Memory</h1>
      <div className={own.head}>
        <p className={styles.lead}>
          What Silas keeps about you, by portal. Silas recalls these when a message needs them;
          change or forget any of them here.
        </p>
        <Button
          disabled={exporting.isPending || none}
          onClick={() => {
            exporting.mutate()
          }}
        >
          Export as JSON
        </Button>
      </div>
      {exporting.error !== null && (
        <p className={styles.error} role="alert">
          Not exported: {exporting.error.message}
        </p>
      )}
      {notice !== null && (
        <p className={styles.ok} role="status">
          {notice}
        </p>
      )}
      <AboutMeCard onSaved={setNotice} />
      <AddFact portals={portals} />
      {!none && (
        <div className={own.filters} role="group" aria-label="Filter facts">
          <label className={styles.field}>
            Portal
            <select
              value={portal}
              onChange={(e) => {
                setPortal(e.target.value)
              }}
            >
              <option value="">All portals</option>
              <PortalOptions portals={portals} current={portal === '' ? undefined : portal} />
            </select>
          </label>
          <label className={styles.field}>
            From
            <select
              value={source}
              onChange={(e) => {
                setSource(e.target.value)
              }}
            >
              <option value="">Anywhere</option>
              {MEMORY_SOURCES.map((s) => (
                <option key={s} value={s}>
                  {sourceWord(s)}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.field}>
            Show
            <select
              value={show}
              onChange={(e) => {
                setShow(e.target.value as Show)
              }}
            >
              {Object.entries(SHOW).map(([id, s]) => (
                <option key={id} value={id}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          <label className={`${styles.field} ${own.search}`}>
            Search
            <input
              type="search"
              value={typed}
              placeholder="A word in a fact"
              onChange={(e) => {
                setTyped(e.target.value)
              }}
            />
          </label>
        </div>
      )}
      <LoadLine read={facts} />
      {facts.data !== undefined && list.length === 0 && (
        <p className={styles.muted}>
          {filtered
            ? 'No fact matches.'
            : 'Nothing kept yet. Add a fact above, or tell Silas “remember …” in a chat.'}
        </p>
      )}
      {groups.map((g) => (
        <section key={g.id} aria-label={g.name} className={own.group}>
          <h2 className={styles.section}>
            {g.name} <span className={styles.count}>{g.facts.length}</span>
          </h2>
          <ul className={own.rows}>
            {g.facts.map((f) => (
              <FactRow key={f.id} fact={f} portals={portals} />
            ))}
          </ul>
        </section>
      ))}
      {!none && <ForgetAll onDone={setNotice} />}
    </div>
  )
}

/** Adds the owner's own fact: its words, where it is filed, its class and its pin. */
function AddFact({ portals }: { portals: PortalNames }) {
  const calls = useMemoryCalls()
  const [text, setText] = useState('')
  const [portal, setPortal] = useState(GENERAL)
  const [sensitivity, setSensitivity] = useState('general')
  const [pinned, setPinned] = useState(false)
  const add = useMutation<unknown, CoreError>({
    mutationFn: () => calls.add({ text, portal, sensitivity, pinned }),
    onSuccess: async () => {
      setText('')
      setPinned(false)
      await calls.refresh()
    },
  })
  return (
    <Card title="Add a fact">
      <form
        className={own.add}
        aria-label="Add a fact"
        onSubmit={(e) => {
          e.preventDefault()
          if (text.trim() !== '') add.mutate()
        }}
      >
        <label className={`${styles.field} ${own.grow}`}>
          A fact for Silas to keep
          <input
            value={text}
            maxLength={MAX_TEXT}
            placeholder="One line, such as when you like to train"
            onChange={(e) => {
              setText(e.target.value)
            }}
          />
        </label>
        <label className={styles.field}>
          Portal
          <select
            value={portal}
            onChange={(e) => {
              setPortal(e.target.value)
            }}
          >
            <PortalOptions portals={portals} />
          </select>
        </label>
        <label className={styles.field}>
          Class
          <select
            value={sensitivity}
            onChange={(e) => {
              setSensitivity(e.target.value)
            }}
          >
            <ClassOptions />
          </select>
        </label>
        <label className={own.check}>
          <Toggle label="Pin" checked={pinned} onChange={setPinned} />
          Pin
        </label>
        <Button type="submit" disabled={text.trim() === '' || add.isPending}>
          Add
        </Button>
        {add.error !== null && (
          <p className={`${styles.error} ${own.full}`} role="alert">
            Not added: {add.error.message}
          </p>
        )}
      </form>
    </Card>
  )
}

/** One fact: its words, where it came from, how sure, when confirmed, and what can be done. */
function FactRow({ fact, portals }: { fact: MemoryFact; portals: PortalNames }) {
  const calls = useMemoryCalls()
  const [editing, setEditing] = useState(false)
  const [forgetting, setForgetting] = useState(false)
  const act = useMutation<unknown, CoreError, () => Promise<unknown>>({
    mutationFn: (run) => run(),
    onSuccess: () => calls.refresh(),
  })
  const run = (fn: () => Promise<unknown>) => {
    act.mutate(fn)
  }
  const sure = Math.round(fact.effectiveConfidence * 100)
  return (
    <li className={own.row} aria-label={fact.text}>
      <div className={own.rowHead}>
        <div className={own.rowText}>
          <p className={own.text}>{fact.text}</p>
          <p className={own.meta}>
            {fact.pinned && <Chip>Pinned</Chip>}
            {fact.stale && (
              <span title="Silas no longer recalls it. Press Still true to keep it, or forget it.">
                <Chip tone="warn">Stale</Chip>
              </span>
            )}
            <span>{sourceWord(fact.source)}</span>
            <span>
              <span className={styles.num}>{sure}%</span> sure
            </span>
            <span>
              confirmed <span className={styles.num}>{dateOf(fact.lastConfirmedAt)}</span>
            </span>
            {fact.sensitivity !== 'general' && <span>{classWord(fact.sensitivity)}</span>}
            {fact.proposal !== null && (
              <a className={styles.link} href={pageHref('automations', location.hash)}>
                From a proposal
              </a>
            )}
          </p>
        </div>
        <div className={own.controls}>
          <button
            type="button"
            className={own.textButton}
            disabled={act.isPending}
            onClick={() => {
              run(() => calls.pin(fact.id, !fact.pinned))
            }}
          >
            {fact.pinned ? 'Unpin' : 'Pin'}
          </button>
          <button
            type="button"
            className={own.textButton}
            disabled={act.isPending}
            onClick={() => {
              run(() => calls.confirm(fact.id))
            }}
          >
            Still true
          </button>
          <button
            type="button"
            className={own.textButton}
            aria-expanded={editing}
            onClick={() => {
              setEditing((e) => !e)
            }}
          >
            Edit
          </button>
          <button
            type="button"
            className={own.textButton}
            onClick={() => {
              setForgetting(true)
            }}
          >
            Forget
          </button>
        </div>
      </div>
      {forgetting && (
        <div className={own.confirm}>
          <span>Forget this fact?</span>
          <Button
            disabled={act.isPending}
            onClick={() => {
              run(() => calls.forget(fact.id))
            }}
          >
            Forget it
          </Button>
          <button
            type="button"
            className={own.textButton}
            onClick={() => {
              setForgetting(false)
            }}
          >
            Keep it
          </button>
        </div>
      )}
      {editing && (
        <EditFact
          fact={fact}
          portals={portals}
          onDone={() => {
            setEditing(false)
          }}
        />
      )}
      {act.error !== null && (
        <p className={styles.error} role="alert">
          Not saved: {act.error.message}
        </p>
      )}
    </li>
  )
}

/** A fact's words, portal and class, saved together; only what changed is sent. */
function EditFact({
  fact,
  portals,
  onDone,
}: {
  fact: MemoryFact
  portals: PortalNames
  onDone: () => void
}) {
  const calls = useMemoryCalls()
  const [text, setText] = useState(fact.text)
  const [portal, setPortal] = useState(fact.portal)
  const [sensitivity, setSensitivity] = useState(fact.sensitivity)
  const changes = {
    ...(text.trim() === fact.text ? {} : { text }),
    ...(portal === fact.portal ? {} : { portal }),
    ...(sensitivity === fact.sensitivity ? {} : { sensitivity }),
  }
  const save = useMutation<unknown, CoreError>({
    mutationFn: () => calls.edit(fact.id, changes),
    onSuccess: async () => {
      onDone()
      await calls.refresh()
    },
  })
  return (
    <form
      className={own.edit}
      aria-label="Edit the fact"
      onSubmit={(e) => {
        e.preventDefault()
        if (Object.keys(changes).length === 0) onDone()
        else save.mutate()
      }}
    >
      <label className={`${styles.field} ${own.grow}`}>
        Words
        <input
          value={text}
          maxLength={MAX_TEXT}
          onChange={(e) => {
            setText(e.target.value)
          }}
        />
      </label>
      <label className={styles.field}>
        Portal
        <select
          value={portal}
          onChange={(e) => {
            setPortal(e.target.value)
          }}
        >
          <PortalOptions portals={portals} current={fact.portal} />
        </select>
      </label>
      <label className={styles.field}>
        Class
        <select
          value={sensitivity}
          onChange={(e) => {
            setSensitivity(e.target.value)
          }}
        >
          <ClassOptions />
        </select>
      </label>
      <Button type="submit" disabled={text.trim() === '' || save.isPending}>
        Save
      </Button>
      <button type="button" className={own.textButton} onClick={onDone}>
        Cancel
      </button>
      {save.error !== null && (
        <p className={`${styles.error} ${own.full}`} role="alert">
          Not saved: {save.error.message}
        </p>
      )}
    </form>
  )
}

/** One piece of "about me" while the owner sorts them. */
interface Piece {
  key: number
  text: string
  keep: boolean
  pin: boolean
  /** Why core refused it on the last Save. */
  refused?: string | undefined
}

/**
 * "About me", which Memory owns (#1440): the one sentence every page says of it, the switch that
 * sends it with every message, and "Turn about me into facts" (#150, ADR-0076 decision 8),
 * shown while the profile has an "about me" text and it has not been turned yet. Nothing changes until Save; then the kept
 * pieces become general facts (pinned where the owner pinned them) and Silas sends the pinned
 * facts instead of the whole text. A piece core refuses stays here with the reason, and the text
 * keeps going to Silas until every kept piece is saved.
 */
function AboutMeCard({ onSaved }: { onSaved: (notice: string) => void }) {
  const profile = useCoreGet('/v1/profile', Profile)
  const converted = useAboutMeConverted()
  const about = profile.data?.profile.aboutMe.trim() ?? ''
  const send = useAboutMeSend()
  const [pieces, setPieces] = useState<Piece[] | null>(null)
  if (about === '' || converted.data !== false) return null
  return (
    <Card title="About me">
      {pieces === null ? (
        <div className={own.aboutClosed}>
          <p className={styles.hint}>{ABOUT_ME_LINE}</p>
          <label className={styles.line}>
            <Toggle
              checked={send.read.data === true}
              label={ABOUT_ME_SWITCH}
              disabled={send.read.data === undefined || send.save.isPending}
              onChange={(on) => {
                send.save.mutate(on)
              }}
            />
            {ABOUT_ME_SWITCH}
          </label>
          {send.save.error !== null && (
            <p className={styles.error} role="alert">
              Not saved: {send.save.error.message}
            </p>
          )}
          <p className={styles.hint}>
            As facts, each piece can be pinned, moved, changed or forgotten on its own.
          </p>
          <Button
            onClick={() => {
              setPieces(
                aboutMePieces(about).map((text, key) => ({ key, text, keep: true, pin: true })),
              )
            }}
          >
            Turn about me into facts
          </Button>
        </div>
      ) : (
        <AboutMePieces
          pieces={pieces}
          setPieces={setPieces}
          onSaved={(n) => {
            setPieces(null)
            onSaved(
              `Saved ${String(n)} ${n === 1 ? 'fact' : 'facts'} from about me. Silas now sends your pinned facts instead of the whole text.`,
            )
          }}
        />
      )}
    </Card>
  )
}

function AboutMePieces({
  pieces,
  setPieces,
  onSaved,
}: {
  pieces: Piece[]
  setPieces: (next: Piece[] | null) => void
  onSaved: (saved: number) => void
}) {
  const calls = useMemoryCalls()
  const pinnedNow = useMemoryFacts({ pinned: true })
  const [saved, setSaved] = useState(0)
  const kept = pieces.filter((p) => p.keep)
  const pins = kept.filter((p) => p.pin).length
  const alreadyPinned = pinnedNow.data?.length
  const room = alreadyPinned === undefined ? undefined : MAX_PINNED - alreadyPinned
  const tooMany = room !== undefined && pins > room
  const unfit = kept.some((p) => p.text.trim() === '' || p.text.trim().length > MAX_TEXT)
  const change = (key: number, part: Partial<Piece>) => {
    setPieces(pieces.map((p) => (p.key === key ? { ...p, ...part } : p)))
  }
  // Silas sends the pinned facts instead of the text only once every kept piece is saved.
  const mark = useMutation<number, CoreError, number>({
    mutationFn: async (total) => {
      await calls.markAboutMeConverted()
      return total
    },
    onSuccess: async (total) => {
      await calls.refresh()
      onSaved(total)
    },
  })
  const store = useMutation<{ left: Piece[]; added: number }, CoreError>({
    mutationFn: async () => {
      const left: Piece[] = []
      let added = 0
      for (const p of kept) {
        try {
          await calls.add({ text: p.text, portal: GENERAL, pinned: p.pin })
          added += 1
        } catch (err) {
          left.push({ ...p, refused: (err as CoreError).message })
        }
      }
      return { left, added }
    },
    onSuccess: async ({ left, added }) => {
      const total = saved + added
      setSaved(total)
      await calls.refresh()
      setPieces(left)
      if (left.length === 0) mark.mutate(total)
    },
  })
  if (mark.error !== null) {
    return (
      <div className={own.aboutClosed}>
        <p className={styles.error} role="alert">
          The facts are saved, but Silas still sends the whole text: {mark.error.message}
        </p>
        <Button
          disabled={mark.isPending}
          onClick={() => {
            mark.mutate(saved)
          }}
        >
          Try again
        </Button>
      </div>
    )
  }
  // After a Save that left refused pieces, dropping the rest finishes the turn.
  const finish = kept.length === 0 && saved > 0
  // The save sends the pieces as they were at the press, so they stay as they are until it ends.
  const saving = store.isPending || mark.isPending
  return (
    <div className={styles.stack}>
      <p className={styles.hint}>
        Edit, drop or pin each piece. Nothing changes until you save: then the kept pieces become
        General facts, and Silas sends your pinned facts instead of the whole text.
      </p>
      <ul className={own.pieces}>
        {pieces.map((p, i) => (
          <li key={p.key} className={p.keep ? own.piece : `${own.piece} ${own.dropped}`}>
            <input
              className={styles.grow}
              aria-label={`Piece ${String(i + 1)}`}
              value={p.text}
              disabled={!p.keep || saving}
              onChange={(e) => {
                change(p.key, { text: e.target.value, refused: undefined })
              }}
            />
            <label className={own.check}>
              <Toggle
                label="Pin"
                checked={p.pin}
                disabled={!p.keep || saving}
                onChange={(pin) => {
                  change(p.key, { pin })
                }}
              />
              Pin
            </label>
            <button
              type="button"
              className={own.textButton}
              disabled={saving}
              onClick={() => {
                change(p.key, { keep: !p.keep })
              }}
            >
              {p.keep ? 'Drop' : 'Keep'}
            </button>
            {p.keep && p.text.trim().length > MAX_TEXT && (
              <span className={`${styles.error} ${own.full}`}>
                Too long: a fact is at most {MAX_TEXT} characters.
              </span>
            )}
            {p.refused !== undefined && (
              <span className={`${styles.error} ${own.full}`} role="alert">
                Not saved: {p.refused}
              </span>
            )}
          </li>
        ))}
      </ul>
      <p className={styles.hint}>
        <span className={styles.num}>{kept.length}</span> kept,{' '}
        <span className={styles.num}>{pins}</span> pinned.
        {alreadyPinned !== undefined && (
          <>
            {' '}
            <span className={styles.num}>{alreadyPinned}</span> of the{' '}
            <span className={styles.num}>{MAX_PINNED}</span> pins are taken already.
          </>
        )}
      </p>
      {tooMany && (
        <p className={styles.error} role="alert">
          At most {MAX_PINNED} facts can be pinned: pin at most {Math.max(0, room)} of these.
        </p>
      )}
      {store.error !== null && (
        <p className={styles.error} role="alert">
          Not saved: {store.error.message}
        </p>
      )}
      <div className={styles.actions}>
        <Button
          variant="primary"
          disabled={(kept.length === 0 && !finish) || tooMany || unfit || saving}
          onClick={() => {
            if (finish) mark.mutate(saved)
            else store.mutate()
          }}
        >
          {finish
            ? 'Finish'
            : `Save ${kept.length === 1 ? 'the fact' : `${String(kept.length)} facts`}`}
        </Button>
        <button
          type="button"
          className={own.textButton}
          disabled={store.isPending}
          onClick={() => {
            setPieces(null)
          }}
        >
          Cancel
        </button>
      </div>
    </div>
  )
}

/**
 * Forget every fact, typed to confirm (ADR-0076, decision 12), and the note that old backups
 * still hold forgotten facts until they rotate out (#71).
 */
function ForgetAll({ onDone }: { onDone: (notice: string) => void }) {
  const calls = useMemoryCalls()
  const [open, setOpen] = useState(false)
  const [words, setWords] = useState('')
  const forget = useMutation<number, CoreError>({
    mutationFn: calls.forgetAll,
    onSuccess: async (n) => {
      setOpen(false)
      setWords('')
      onDone(`Forgot ${String(n)} ${n === 1 ? 'fact' : 'facts'}.`)
      await calls.refresh()
    },
  })
  const typed = words.trim().toLowerCase() === FORGET_ALL_WORDS
  return (
    <section className={own.foot} aria-label="Forget everything">
      <p className={styles.hint}>
        Forgotten facts stay in older backups until those backups rotate out.
      </p>
      {open ? (
        <div className={own.confirm}>
          <label className={styles.field}>
            Type “{FORGET_ALL_WORDS}” to forget every fact
            <input
              value={words}
              onChange={(e) => {
                setWords(e.target.value)
              }}
            />
          </label>
          <Button
            disabled={!typed || forget.isPending}
            onClick={() => {
              forget.mutate()
            }}
          >
            Forget every fact
          </Button>
          <button
            type="button"
            className={own.textButton}
            onClick={() => {
              setOpen(false)
              setWords('')
            }}
          >
            Cancel
          </button>
        </div>
      ) : (
        <button
          type="button"
          className={own.textButton}
          onClick={() => {
            setOpen(true)
          }}
        >
          Forget everything…
        </button>
      )}
      {forget.error !== null && (
        <p className={styles.error} role="alert">
          Nothing forgotten: {forget.error.message}
        </p>
      )}
    </section>
  )
}
