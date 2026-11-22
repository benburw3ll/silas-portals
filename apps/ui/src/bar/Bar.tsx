// The prompt (#974, #976, ADR-0049): the command bar as a row at the console's foot, always
// there. One text area that grows from one line to six. A line that starts with a slash lists the
// running portals' commands that match its first word (name, then description; prefix, then
// substring), and Enter runs the picked one with the rest of the line as its arg: never AI. Any
// other line goes to Silas on Enter, under the caps; Shift+Enter is a new line. What Silas would
// change comes back as a plan (Plan.tsx): a checklist the owner saves with one press, Ctrl+Enter,
// or cancels with Escape. A result opens upward from the row, and Escape closes it and gives the
// keyboard back. Its token holds the `commands` scope: GET /v1/commands, POST /v1/commands/run,
// /plan, /plan/:id/run and /plan/:id/cancel, no more. Nothing typed or shown is logged or kept in
// the browser's storage.
import { Button } from '@silas/ui'
import { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { useQuery } from '@tanstack/react-query'
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { z } from 'zod'
import { LightMarkdown } from './markdown.tsx'
import { PlanAnswer, PlanRun, PlanView, type PlanState } from './Plan.tsx'
import styles from './Bar.module.css'

export const Command = z.object({
  command: z.string(),
  description: z.string(),
  portal: z.string(),
  portalName: z.string(),
})
export type Command = z.infer<typeof Command>
const Commands = z.object({ commands: z.array(Command) })
const Reply = z.object({
  text: z.string(),
  buttons: z.array(z.array(z.object({ text: z.string(), command: z.string() }))),
  // Core's data URL only, so a reply can never make the prompt load from elsewhere.
  photo: z.string().startsWith('data:image/').nullable(),
})
const Cancelled = z.object({ cancelled: z.boolean() })

export const PLACEHOLDER = 'Tell Silas about your day, or type / for commands'
export const NO_MATCH = 'No command matches. Type / to list them all.'
export const OFFLINE = 'Offline'

/** The row, and the window at its tallest, in logical pixels (layout.rs `PROMPT_H`, bar.rs). */
export const ROW_H = 44
export const MAX_H = 480
/** The field: one line of text, and its padding and border, top and bottom together. */
export const LINE_H = 20
const FIELD_EDGE = 12
const FIELD_BORDER = 2
/** The field grows to this many lines, then scrolls. */
export const MAX_LINES = 6
const FIELD_MIN = LINE_H + FIELD_EDGE
const FIELD_MAX = MAX_LINES * LINE_H + FIELD_EDGE
/** Between a result and the row. */
const GAP = 8

/** What the page asks of its window. */
export interface BarShell {
  /** The height the page needs, for a longer line or a result; null for the row alone. */
  grow(height: number | null): void
  /** Escape: back to what the page needs, and the keyboard goes back to the window that had it. */
  close(): void
}

/** The commands matching the line's first word: name, then description; prefix, then substring. */
export function matching(commands: readonly Command[], line: string): Command[] {
  const first = line.trim().split(/\s+/)[0] ?? ''
  const word = first.replace(/^\//, '').toLowerCase()
  // A bare slash lists every command, in core's order (#831); an empty line lists none.
  if (word === '') return first === '/' ? [...commands] : []
  const rank = ({ command, description }: Command): number => {
    const about = description.toLowerCase()
    if (command === word) return 0
    if (command.startsWith(word)) return 1
    if (command.includes(word)) return 2
    if (about.startsWith(word)) return 3
    return about.includes(word) ? 4 : -1
  }
  return commands
    .map((c) => ({ c, r: rank(c) }))
    .filter(({ r }) => r >= 0)
    .sort((a, b) => a.r - b.r)
    .map(({ c }) => c)
}

/** A line ("/quit had 3", or a button's) as the command and its arg. */
export function splitLine(line: string): { command: string; arg: string } {
  const [first = '', ...rest] = line.trim().split(/\s+/)
  return { command: first.replace(/^\//, ''), arg: rest.join(' ') }
}

/** Whether a line is a command's: only a line that starts with a slash is (ADR-0049). */
export const isSlash = (line: string): boolean => line.trimStart().startsWith('/')

const cost = (n: number) => `$${n.toFixed(n > 0 && n < 0.01 ? 4 : 2)}`

type Shown =
  | { kind: 'reply'; reply: z.infer<typeof Reply> }
  | { kind: 'answer'; answer: { text: string; usd: number } }
  /** What Silas would change (#976): nothing of it is saved until the owner's Save. */
  | { kind: 'plan'; plan: PlanState }
  | { kind: 'note'; text: string }
  /** A request that failed (#833): shown in the failing tone, never as a hint. */
  | { kind: 'error'; text: string }

/** Who is answering: a portal's command, or Silas. */
type Busy = 'command' | 'silas'

/**
 * Whether Ctrl+Enter is the open plan's Save: only while the field is empty or still holds the
 * line that made the plan. With anything else typed it is that line's Enter, a new turn, so a
 * correction typed under a plan is never answered by saving the old plan.
 */
export const savesPlan = (line: string, plan: PlanState): boolean =>
  line.trim() === '' || line.trim() === plan.line

/** A plan the owner can still save: not saved, not gone. */
const openPlan = (shown: Shown | null): PlanState | null =>
  shown?.kind === 'plan' && shown.plan.results === null && !shown.plan.gone ? shown.plan : null

export function Bar({ shell }: { shell: BarShell }) {
  const client = useCore()
  const list = useQuery({
    queryKey: ['bar', 'commands'],
    queryFn: ({ signal }) => client.request('GET', '/v1/commands', Commands, { signal }),
    // Core away: asked again until it answers, so "Offline" clears by itself.
    refetchInterval: (q) => (q.state.status === 'error' ? 5000 : false),
  })
  const offline = list.error instanceof CoreError && list.error.status === 0
  const [line, setLine] = useState('')
  const [picked, setPicked] = useState(0)
  const [shown, setShown] = useState<Shown | null>(null)
  const [busy, setBusy] = useState<Busy | null>(null)
  /** Escape hid the list: it stays hidden until the line changes. */
  const [hidden, setHidden] = useState(false)
  const [fieldH, setFieldH] = useState(FIELD_MIN)
  /** Bumped when a reply's photo has loaded, so the window is measured again. */
  const [, setLoaded] = useState(0)
  const field = useRef<HTMLTextAreaElement>(null)
  const rows = useRef<HTMLUListElement>(null)
  const result = useRef<HTMLDivElement>(null)
  const asked = useRef<number | null | undefined>(undefined)
  const slash = isSlash(line)
  const matches = useMemo(
    () => (slash ? matching(list.data?.commands ?? [], line) : []),
    [list.data, line, slash],
  )
  const listed = busy === null && shown === null && !hidden && matches.length > 0
  const pending = openPlan(shown)

  // The picked row stays in the list's view when the arrows move past its edge: every command
  // on a bare slash is taller than the window.
  useEffect(() => {
    const box = rows.current
    const row = box?.children[picked]
    if (box === null || !(row instanceof HTMLElement)) return
    const top = row.offsetTop - box.offsetTop
    if (top < box.scrollTop) box.scrollTop = top
    else if (top + row.offsetHeight > box.scrollTop + box.clientHeight) {
      box.scrollTop = top + row.offsetHeight - box.clientHeight
    }
  }, [picked, matches])

  // The field is as tall as its text, from one line to six; past that it scrolls.
  useLayoutEffect(() => {
    const el = field.current
    if (el === null) return
    el.style.height = 'auto'
    const wanted = el.scrollHeight + FIELD_BORDER
    const h = Math.min(Math.max(wanted, FIELD_MIN), FIELD_MAX)
    el.style.height = `${String(h)}px`
    el.style.overflowY = wanted > FIELD_MAX ? 'auto' : 'hidden'
    setFieldH(h)
  }, [line])

  // The window is as tall as the row, its field and a result need, up to its most. Measured
  // after every render: a result's height is its content's.
  useLayoutEffect(() => {
    const box = result.current
    const above = box === null ? 0 : box.scrollHeight + GAP
    const h = ROW_H - FIELD_MIN + fieldH + above
    const want = h <= ROW_H ? null : Math.min(h, MAX_H)
    if (want === asked.current) return
    asked.current = want
    shell.grow(want)
  })

  // The window got the keyboard (the owner's click, the hotkey, the strip's control): typing
  // goes to the field.
  useEffect(() => {
    const onFocus = () => {
      if (document.activeElement === document.body) field.current?.focus()
    }
    window.addEventListener('focus', onFocus)
    return () => {
      window.removeEventListener('focus', onFocus)
    }
  }, [])

  /** Changes the plan shown, if it is still the one with this id. */
  const patchPlan = (id: number, patch: (p: PlanState) => PlanState) => {
    setShown((s) =>
      s?.kind === 'plan' && s.plan.id === id ? { kind: 'plan', plan: patch(s.plan) } : s,
    )
  }
  /** Ends a plan in core: nothing of it can be saved after this. A failure changes nothing here. */
  const drop = (plan: PlanState) => {
    client
      .request('POST', `/v1/commands/plan/${String(plan.id)}/cancel`, Cancelled, { body: {} })
      .catch(() => undefined)
  }

  /** One request. `clear` says whether the line goes after it worked: a failure keeps it. */
  const send = async (who: Busy, load: () => Promise<Shown>, clear: (s: Shown) => boolean) => {
    setBusy(who)
    try {
      const next = await load()
      setShown(next)
      if (clear(next)) setLine('')
    } catch (err) {
      setShown({ kind: 'error', text: err instanceof CoreError ? err.message : String(err) })
    } finally {
      setBusy(null)
      setPicked(0)
      setHidden(false)
    }
  }
  const run = (command: string, arg: string, typed: boolean) => {
    // A reply takes an open plan's place on screen, so the plan ends in core too.
    if (pending !== null) drop(pending)
    return send(
      'command',
      async () => ({
        kind: 'reply',
        reply: await client.request('POST', '/v1/commands/run', Reply, { body: { command, arg } }),
      }),
      () => typed,
    )
  }
  /** One turn of Silas (#975): an answer, or a plan of what it would change. */
  const ask = (text: string) => {
    // A plan still open is replaced by this turn's: it must not be saved from elsewhere later.
    if (pending !== null) drop(pending)
    return send(
      'silas',
      async () => {
        const a = await client.request('POST', '/v1/commands/plan', PlanAnswer, { body: { text } })
        if (a.plan === null) return { kind: 'answer', answer: { text: a.text, usd: a.usd } }
        return {
          kind: 'plan',
          plan: {
            line: text,
            text: a.text,
            usd: a.usd,
            id: a.plan.id,
            expires: a.plan.expires,
            items: a.plan.items,
            // Every entry starts ticked: the owner unticks what to leave out.
            ticked: a.plan.items.map((i) => i.n),
            saving: false,
            results: null,
            gone: false,
            error: null,
          },
        }
      },
      // The line stays under a plan until a Save has worked.
      (s) => s.kind !== 'plan',
    )
  }
  /** The owner's Save: the ticked items' numbers, and each one's result back. No AI. */
  const save = async (plan: PlanState) => {
    if (plan.saving || plan.ticked.length === 0) return
    const keep = [...plan.ticked].sort((a, b) => a - b)
    patchPlan(plan.id, (p) => ({ ...p, saving: true, error: null }))
    try {
      const path = `/v1/commands/plan/${String(plan.id)}/run`
      const { results } = await client.request('POST', path, PlanRun, { body: { keep } })
      patchPlan(plan.id, (p) => ({
        ...p,
        saving: false,
        results: new Map(results.map((r) => [r.n, { ok: r.ok, message: r.message }])),
      }))
      // Every kept item ran: the line has done its work. One that failed keeps it.
      if (results.length === keep.length && results.every((r) => r.ok)) {
        setLine((now) => (now.trim() === plan.line ? '' : now))
      }
    } catch (err) {
      // Used, cancelled or past its time: core has no such plan to run any more.
      const gone = err instanceof CoreError && (err.status === 409 || err.status === 404)
      patchPlan(plan.id, (p) => ({
        ...p,
        saving: false,
        gone,
        error: gone ? null : err instanceof CoreError ? err.message : String(err),
      }))
    }
  }
  const cancel = (plan: PlanState) => {
    drop(plan)
    setShown(null)
  }

  // Wherever the focus is, the field, a box or a button: Ctrl+Enter saves an open plan while
  // the field still stands for it (savesPlan), and Escape cancels it, closes any result and gives
  // the keyboard back. The line stays.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Enter' && e.ctrlKey && pending !== null && savesPlan(line, pending)) {
        e.preventDefault()
        void save(pending)
        return
      }
      if (e.key !== 'Escape') return
      e.preventDefault()
      if (pending !== null) drop(pending)
      setShown(null)
      setHidden(true)
      shell.close()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  })

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // The Enter that ends an input method's composition is the composition's, not the prompt's.
    if (e.nativeEvent.isComposing) return
    // The arrows move the pick only while the list shows it; otherwise they move the caret.
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && listed) {
      e.preventDefault()
      const step = e.key === 'ArrowDown' ? 1 : matches.length - 1
      setPicked((p) => (Math.min(p, matches.length - 1) + step) % matches.length)
      return
    }
    // Shift+Enter is a new line, which the field adds by itself.
    if (e.key !== 'Enter' || e.shiftKey) return
    e.preventDefault()
    // Ctrl+Enter under the plan this line made is its Save (above), never another turn.
    if (e.ctrlKey && pending !== null && savesPlan(line, pending)) return
    const text = line.trim()
    // An empty field has nothing to run and nothing to say; a second Enter waits for the first.
    if (busy !== null || text === '') return
    // With no core nothing is sent, and the line stays.
    if (offline) return
    if (!slash) {
      // The line under its own open plan is already asked: Enter again would only spend more.
      if (pending?.line !== text) void ask(text)
      return
    }
    const chosen = matches[Math.min(picked, matches.length - 1)]
    if (chosen !== undefined) void run(chosen.command, splitLine(line).arg, true)
    else if (list.error !== null) setShown({ kind: 'error', text: list.error.message })
    else if (list.data === undefined) setShown({ kind: 'note', text: 'Loading the commands…' })
    else setShown({ kind: 'note', text: NO_MATCH })
  }

  const status = offline
    ? OFFLINE
    : busy === 'silas'
      ? 'Silas is working…'
      : busy === 'command'
        ? 'Working…'
        : null
  let above: ReactNode = null
  if (listed) {
    above = (
      <ul className={styles.list} aria-label="Matching commands" ref={rows}>
        {matches.map((c, i) => (
          <li
            key={`${c.portal}/${c.command}`}
            className={i === picked ? styles.picked : undefined}
            aria-current={i === picked}
            // The description is cut to one line: the whole of it on hover (#882).
            title={c.description}
            // A click runs the row as Enter runs the picked one (#831); the field keeps the keys.
            // Only a mouse that moves picks a row: when the arrows scroll the list under a
            // still cursor the browser reports the row now under it, and the pick must not
            // jump there.
            onMouseMove={() => {
              if (picked !== i) setPicked(i)
            }}
            onMouseDown={(e) => {
              // The press never takes the focus from the field.
              e.preventDefault()
            }}
            onClick={() => {
              void run(c.command, splitLine(line).arg, true)
            }}
          >
            <span className={styles.name}>/{c.command}</span>
            <span className={styles.about}>{c.description}</span>
            <span className={styles.portal}>{c.portalName}</span>
          </li>
        ))}
      </ul>
    )
  } else if (busy === null && shown?.kind === 'plan') {
    const { plan } = shown
    above = (
      <PlanView
        plan={plan}
        onTick={(n, ticked) => {
          patchPlan(plan.id, (p) => ({
            ...p,
            ticked: ticked
              ? [...p.ticked.filter((t) => t !== n), n]
              : p.ticked.filter((t) => t !== n),
          }))
        }}
        onSave={() => void save(plan)}
        onCancel={() => {
          cancel(plan)
          field.current?.focus()
        }}
        onAgain={() => {
          field.current?.focus()
          // The line that made the plan, sent again as a new turn.
          void ask(plan.line)
        }}
      />
    )
  } else if (busy === null && shown !== null && shown.kind !== 'plan') {
    above = (
      <Result
        shown={shown}
        onLoad={() => {
          setLoaded((n) => n + 1)
        }}
        onButton={(command) => {
          const next = splitLine(command)
          field.current?.focus()
          // A button's line is the reply's, not the field's: a draft in the field stays.
          void run(next.command, next.arg, false)
        }}
      />
    )
  }

  return (
    // The row comes first, so Tab goes from the field up into a plan's boxes; the page draws it
    // at the foot (Bar.module.css).
    <div className={styles.bar}>
      <div className={styles.row}>
        <textarea
          className={styles.field}
          // Typing starts as soon as the window has the keyboard.
          autoFocus
          aria-label="Prompt"
          placeholder={PLACEHOLDER}
          rows={1}
          spellCheck={false}
          // Held while a command or Silas answers, so the answer is for the line shown.
          readOnly={busy !== null}
          ref={field}
          value={line}
          onChange={(e) => {
            setLine(e.currentTarget.value)
            setPicked(0)
            // A plan stays while the owner types on: only its own buttons and keys end it.
            setShown((s) => (s?.kind === 'plan' ? s : null))
            setHidden(false)
          }}
          onKeyDown={onKey}
        />
        {status !== null && (
          <span className={styles.status} role="status" data-offline={offline}>
            {status}
          </span>
        )}
      </div>
      {above !== null && (
        <div className={styles.above} ref={result}>
          {above}
        </div>
      )}
    </div>
  )
}

function Result({
  shown,
  onButton,
  onLoad,
}: {
  shown: Exclude<Shown, { kind: 'plan' }>
  onButton: (slash: string) => void
  onLoad: () => void
}) {
  if (shown.kind === 'note') return <p className={styles.note}>{shown.text}</p>
  if (shown.kind === 'error') {
    return (
      <p className={styles.error} role="alert">
        {shown.text}
      </p>
    )
  }
  if (shown.kind === 'answer') {
    const { text, usd } = shown.answer
    return (
      <div className={styles.reply}>
        <LightMarkdown text={text} />
        <p className={styles.cost}>Silas · {cost(usd)}</p>
      </div>
    )
  }
  const { reply } = shown
  return (
    <div className={styles.reply}>
      {reply.photo !== null && (
        <img className={styles.photo} src={reply.photo} alt="" onLoad={onLoad} />
      )}
      <LightMarkdown text={reply.text} />
      {reply.buttons.map((row, i) => (
        <div key={i} className={styles.buttons}>
          {row.map((b) => (
            <Button
              key={`${b.text}${b.command}`}
              onClick={() => {
                onButton(b.command)
              }}
            >
              {b.text}
            </Button>
          ))}
        </div>
      ))}
    </div>
  )
}
