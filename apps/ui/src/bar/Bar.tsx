// The command bar (#504): one field. As the owner types, the running portals' commands that match
// the first word, by name and then by description (prefix first, then substring), each with its
// portal. Enter runs the picked one with the rest of the line as its arg and shows the reply with
// its buttons; Ctrl+Enter asks Silas with the whole line, the bar's only way to spend AI. Its
// token holds the `commands` scope: GET /v1/commands, POST /v1/commands/run and /ask, no more.
import { Button } from '@silas/ui'
import { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { z } from 'zod'
import { LightMarkdown } from './markdown.tsx'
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
  // Core's data URL only, so a reply can never make the bar load from elsewhere.
  photo: z.string().startsWith('data:image/').nullable(),
})
const Answer = z.object({ text: z.string(), usd: z.number(), asks: z.number().optional() })

export const NO_MATCH = 'No command matches. Ctrl+Enter asks Silas.'

/** What the page asks of its window: room for a list or a reply, or to close (Escape). */
export interface BarShell {
  grow(open: boolean): void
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
    // The command the word names comes first, so the line a run leaves in the field runs it again.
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

const cost = (n: number) => `$${n.toFixed(n > 0 && n < 0.01 ? 4 : 2)}`

type Shown =
  | { kind: 'reply'; reply: z.infer<typeof Reply> }
  | { kind: 'answer'; answer: z.infer<typeof Answer> }
  | { kind: 'note'; text: string }
  /** A request that failed (#833): shown in the failing tone, never as a hint. */
  | { kind: 'error'; text: string }

export function Bar({ shell }: { shell: BarShell }) {
  const client = useCore()
  const list = useQuery({
    queryKey: ['bar', 'commands'],
    queryFn: ({ signal }) => client.request('GET', '/v1/commands', Commands, { signal }),
  })
  const [line, setLine] = useState('')
  const [picked, setPicked] = useState(0)
  const [shown, setShown] = useState<Shown | null>(null)
  const [busy, setBusy] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const rows = useRef<HTMLUListElement>(null)
  const matches = useMemo(() => matching(list.data?.commands ?? [], line), [list.data, line])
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
  const open = matches.length > 0 || shown !== null || busy
  const listed = !busy && shown === null && matches.length > 0
  useEffect(() => {
    shell.grow(open)
  }, [shell, open])
  // Escape closes the bar wherever the focus is: the field or a reply's button.
  useEffect(() => {
    const onEscape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      shell.close()
    }
    window.addEventListener('keydown', onEscape)
    return () => {
      window.removeEventListener('keydown', onEscape)
    }
  }, [shell])

  const send = async (load: () => Promise<Shown>) => {
    setBusy(true)
    try {
      setShown(await load())
    } catch (err) {
      setShown({ kind: 'error', text: err instanceof CoreError ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }
  const run = (command: string, arg: string) => {
    // The field shows the line that ran (#831), so the reply under it is for the line shown.
    setLine(arg === '' ? `/${command}` : `/${command} ${arg}`)
    setPicked(0)
    return send(async () => ({
      kind: 'reply',
      reply: await client.request('POST', '/v1/commands/run', Reply, { body: { command, arg } }),
    }))
  }
  const ask = (text: string) =>
    send(async () => ({
      kind: 'answer',
      answer: await client.request('POST', '/v1/commands/ask', Answer, { body: { text } }),
    }))

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    // The Enter that ends an input method's composition is the composition's, not the bar's.
    if (e.nativeEvent.isComposing) return
    // The arrows move the pick only while the list shows it: under a reply, a pick moved out of
    // sight would make Enter run another command than the line shown.
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && listed) {
      e.preventDefault()
      const step = e.key === 'ArrowDown' ? 1 : matches.length - 1
      setPicked((p) => (Math.min(p, matches.length - 1) + step) % matches.length)
    } else if (e.key === 'Enter' && !busy) {
      e.preventDefault()
      // Only Ctrl+Enter reaches Silas: plain Enter never costs AI.
      if (e.ctrlKey) {
        if (line.trim() !== '') void ask(line.trim())
        return
      }
      // An empty field has nothing to run and nothing to say.
      if (line.trim() === '') return
      const chosen = matches[Math.min(picked, matches.length - 1)]
      if (chosen !== undefined) void run(chosen.command, splitLine(line).arg)
      else if (list.error !== null) setShown({ kind: 'error', text: list.error.message })
      else if (list.data === undefined) setShown({ kind: 'note', text: 'Loading the commands…' })
      else setShown({ kind: 'note', text: NO_MATCH })
    }
  }

  return (
    <div className={styles.bar}>
      <input
        className={styles.field}
        // The window opens for typing: the shell gives it the focus.
        autoFocus
        aria-label="Command"
        placeholder="Type a command, or / to list them. Ctrl+Enter asks Silas"
        spellCheck={false}
        // Held while a command or Silas answers, so the answer is for the line shown.
        readOnly={busy}
        ref={field}
        value={line}
        onChange={(e) => {
          setLine(e.currentTarget.value)
          setPicked(0)
          setShown(null)
        }}
        onKeyDown={onKey}
      />
      {busy && <p className={styles.note}>Working…</p>}
      {listed && (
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
                void run(c.command, splitLine(line).arg)
              }}
            >
              <span className={styles.name}>/{c.command}</span>
              <span className={styles.about}>{c.description}</span>
              <span className={styles.portal}>{c.portalName}</span>
            </li>
          ))}
        </ul>
      )}
      {!busy && shown !== null && (
        <Result
          shown={shown}
          onButton={(slash) => {
            const { command, arg } = splitLine(slash)
            field.current?.focus()
            void run(command, arg)
          }}
        />
      )}
    </div>
  )
}

function Result({ shown, onButton }: { shown: Shown; onButton: (slash: string) => void }) {
  if (shown.kind === 'note') return <p className={styles.note}>{shown.text}</p>
  if (shown.kind === 'error') {
    return (
      <p className={styles.error} role="alert">
        {shown.text}
      </p>
    )
  }
  if (shown.kind === 'answer') {
    const { text, usd, asks = 0 } = shown.answer
    return (
      <div className={styles.reply}>
        <LightMarkdown text={text} />
        {asks > 0 && (
          <p className={styles.note}>
            Silas wants your OK for a change, which the bar can’t give: ask again in the hub.
          </p>
        )}
        <p className={styles.cost}>Silas · {cost(usd)}</p>
      </div>
    )
  }
  const { reply } = shown
  return (
    <div className={styles.reply}>
      {reply.photo !== null && <img className={styles.photo} src={reply.photo} alt="" />}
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
