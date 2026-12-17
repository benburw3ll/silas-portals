// The prompt (#974, #976, #1001; ADR-0049, ADR-0050): the command bar as a row at the console's
// foot, always there. One text area that grows from one line to six. A line that starts with a
// slash lists the running portals' commands that match its first word (name, then description;
// prefix, then substring; a description only while the line is that one word, #1071), and Enter
// runs the picked one with the rest of the line as its arg: never AI. Its reply shows above the row and never joins the chat.
//
// Any other line goes to Silas on Enter, under the caps; Shift+Enter is a new line. It opens the
// chat: a thread above the row, oldest at the top, with what the owner said and what Silas
// answered. What Silas would change is the chat's one open plan (Plan.tsx), pinned at the
// thread's foot as core answers it after each turn: a checklist the owner saves with one press
// or Ctrl+Enter, and changes by talking. The chat stays open while the owner types on and when
// another app takes the focus; its close control and Escape close it, and the thread and the
// plan come back on the next free line or from the row's Chat control. The thread is read from
// core when the window opens, so it is there after a restart.
//
// What opens above the row never covers the console's strip, and never its rail while the
// console is open (#1004). The page says how tall its row is and how much it has to show above
// it; the shell decides where that goes (over the tiles above the strip, or in the pane beside
// the rail) and tells the page with two CSS variables, the gap to leave between its two parts
// and how far the upper one starts from the left (Bar.module.css). The chat has a place, not its
// text's size (#1028): two more numbers from the shell say whether the console is open and how
// much room the upper part can get, and the chat asks for all of it while the console is open,
// else at least CHAT_MIN, growing with its thread.
//
// The weekly report (#147) is Silas's one turn of his own in this chat. The row asks core once a
// minute whether one came: a brief the thread doesn't have yet joins its foot, and while it is
// unread the row's control says "Chat · weekly report". It never opens the chat or takes the
// keyboard by itself; when the window gets the keyboard (the strip's "Weekly report from Silas"
// gives it) the chat opens with it, and the chat shown marks it read, for the row and the strip.
//
// Its token holds the `commands` scope: GET /v1/commands, POST /v1/commands/run, /plan,
// /plan/:id/run and /plan/:id/cancel, GET /v1/commands/chat, POST /v1/commands/chat/reset, GET
// /v1/commands/brief and POST /v1/commands/brief/read, no more. Nothing typed or shown is logged
// or kept in the browser's storage.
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
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { z } from 'zod'
import { LightMarkdown } from './markdown.tsx'
import {
  cost,
  nextPlan,
  okOf,
  OpenPlan,
  PlanAnswer,
  PlanRun,
  PlanView,
  waiting,
  type PlanState,
} from './Plan.tsx'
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
/** The desktop chat as core remembers it: its turns, core's notes of a plan, and the open plan. */
const ChatRead = z.object({
  turns: z.array(
    z.object({ who: z.enum(['owner', 'silas', 'core']), at: z.string(), text: z.string() }),
  ),
  plan: OpenPlan.nullable(),
})
const ChatReset = z.object({ cleared: z.boolean() })
/** The last weekly report in this chat (#147), and whether the chat was opened since it came. */
const BriefRead = z.object({
  unread: z.boolean(),
  at: z.string().nullable(),
  text: z.string().nullable(),
})
const BriefMarked = z.object({ read: z.boolean() })
/** While a plan turn runs (#1070): the names of the portals its tools are in, nothing else. */
const TurnNow = z.object({ running: z.boolean(), portals: z.array(z.string()) })

export const PLACEHOLDER = 'Tell Silas about your day, or type / for commands'
export const NO_MATCH = 'No command matches. Type / to list them all.'
export const OFFLINE = 'Offline'
/** How often the row asks which portals a running turn is in. */
const PROGRESS_MS = 800
/** How often the row asks whether a weekly report came: core's job looks once a minute. */
const BRIEF_MS = 60_000
/** The row's Chat control while a weekly report is unread (#147). */
export const BRIEF_LABEL = 'Chat · weekly report'

/** While Silas works: the row's status with no portal named, and the thread's foot (#1069). */
export const WORKING = 'Silas is working…'
/** The one quiet line of the empty thread "New chat" leaves (#1069). */
export const NEW_CHAT_LINE = 'New chat. Nothing is remembered from the last one.'

/** The row's status while Silas works, from the portals' names only: "Silas is working: Meals…". */
function workingOn(portals: readonly string[]): string {
  const last = portals.at(-1)
  if (last === undefined) return WORKING
  const rest = portals.slice(0, -1)
  return `Silas is working: ${rest.length === 0 ? last : `${rest.join(', ')} and ${last}`}…`
}

export const NEW_CHAT_ASK = 'Forget this chat and cancel the list that waits?'

/** The row, in logical pixels (layout.rs `PROMPT_H`, bar.rs). */
export const ROW_H = 44
/**
 * The most the page asks for above its row (layout.rs `PROMPT_ABOVE_MAX`). The shell gives what
 * the console and the work area allow, and what does not fit scrolls.
 */
const ABOVE_MAX = 2000
/** The field: one line of text, and its padding and border, top and bottom together. */
export const LINE_H = 20
const FIELD_EDGE = 12
const FIELD_BORDER = 2
/** The field grows to this many lines, then scrolls. */
export const MAX_LINES = 6
const FIELD_MIN = LINE_H + FIELD_EDGE
const FIELD_MAX = MAX_LINES * LINE_H + FIELD_EDGE
/** The thread counts as at its newest entry within this many pixels of its end. */
const AT_END_PX = 24
/** The plate around what is above the row: its padding and border, top and bottom together. */
export const ABOVE_EDGE = 12
/**
 * The least the chat asks above the row while the console is closed (#1028): the chat has a
 * place, not its text's size, so a short chat is no low strip and a turn never moves its head.
 */
export const CHAT_MIN = 320

/**
 * What the shell says of the console (#1028), on the page's root as it sets `--prompt-hole`:
 * `--prompt-open` 1 while the console is open, and `--prompt-room` the most the upper part can
 * get, in CSS px. One string, so a script that changes neither changes nothing here.
 */
const shellSaid = (): string => {
  const s = document.documentElement.style
  return `${s.getPropertyValue('--prompt-open').trim()}|${s.getPropertyValue('--prompt-room').trim()}`
}
const onShellSays = (changed: () => void): (() => void) => {
  const watch = new MutationObserver(changed)
  watch.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] })
  return () => {
    watch.disconnect()
  }
}
/** The console open or not, and the most the chat can ask: ABOVE_MAX while the shell says none. */
function placeOf(said: string): { open: boolean; most: number } {
  const [open, room = ''] = said.split('|')
  const px = Number.parseFloat(room)
  return { open: open === '1', most: px > 0 ? Math.min(px, ABOVE_MAX) : ABOVE_MAX }
}

/** What the page needs of its window: the row's height, and how much it shows above the row. */
export interface BarRoom {
  /** The row, taller than ROW_H for a draft of more than one line. */
  row: number
  /** The list, the reply or the chat above the row; 0 for none. */
  above: number
}

/** What the page asks of its window. */
export interface BarShell {
  /** What the page needs, for a longer line or something above the row; null for the row alone. */
  grow(room: BarRoom | null): void
  /** Escape: back to what the page needs, and the keyboard goes back to the window that had it. */
  close(): void
}

/**
 * The commands matching the line's first word: name, then description; prefix, then substring.
 * A description match is for browsing, so it counts only while the line is that one word: once
 * the line has a second, only a name matches (#1071), and a sentence never runs a command it
 * did not name.
 */
export function matching(commands: readonly Command[], line: string): Command[] {
  const [first = '', ...rest] = line.trim().split(/\s+/)
  const word = first.replace(/^\//, '').toLowerCase()
  // A bare slash lists every command, in core's order (#831); an empty line lists none.
  if (word === '') return first === '/' ? [...commands] : []
  const browsing = rest.length === 0
  const rank = ({ command, description }: Command): number => {
    const about = description.toLowerCase()
    if (command === word) return 0
    if (command.startsWith(word)) return 1
    if (command.includes(word)) return 2
    if (!browsing) return -1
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
function splitLine(line: string): { command: string; arg: string } {
  const [first = '', ...rest] = line.trim().split(/\s+/)
  return { command: first.replace(/^\//, ''), arg: rest.join(' ') }
}

/** Whether a line is a command's: only a line that starts with a slash is (ADR-0049). */
const isSlash = (line: string): boolean => line.trimStart().startsWith('/')

/** A command's result: above the row, in place of the chat until it goes, and never in the thread. */
type Shown =
  | { kind: 'reply'; reply: z.infer<typeof Reply> }
  | { kind: 'note'; text: string }
  /** A request that failed (#833): shown in the failing tone, never as a hint. */
  | { kind: 'error'; text: string }

/** One entry of the thread. `key` is the page's own, for React. */
type Entry =
  | {
      key: number
      /** `note`: core's own line, that a plan was saved or cancelled. */
      kind: 'owner' | 'silas' | 'note'
      text: string
      /** What a turn of this session cost; a turn read back from core has none. */
      usd?: number
    }
  /** A Save of this session, with each item's result. */
  | { key: number; kind: 'saved'; plan: PlanState }

/** Who is answering: a portal's command, or Silas. */
type Busy = 'command' | 'silas'

/**
 * Whether Ctrl+Enter is the open plan's Save: only while the field is empty. With anything typed
 * it is that line's Enter, a new turn, so a correction typed under a plan is never answered by
 * saving the plan as it stood.
 */
const savesPlan = (line: string): boolean => line.trim() === ''

/** A plan the owner can still save: not saved, not gone. */
const canSave = (plan: PlanState | null): plan is PlanState =>
  plan !== null && plan.results === null && !plan.gone

export function Bar({ shell }: { shell: BarShell }) {
  const client = useCore()
  const list = useQuery({
    queryKey: ['bar', 'commands'],
    queryFn: ({ signal }) => client.request('GET', '/v1/commands', Commands, { signal }),
    // Core away: asked again until it answers, so "Offline" clears by itself.
    refetchInterval: (q) => (q.state.status === 'error' ? 5000 : false),
  })
  // The chat as core remembers it (#1001), read once when the window opens: the thread is there
  // after a restart, and nothing of it lives in the browser's storage.
  const remembered = useQuery({
    queryKey: ['bar', 'chat'],
    queryFn: ({ signal }) => client.request('GET', '/v1/commands/chat', ChatRead, { signal }),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchInterval: (q) => (q.state.status === 'error' ? 5000 : false),
  })
  // The weekly report (#147): asked once a minute, and again by the focus listener below when the
  // window gets the keyboard (TanStack Query's own focus refetch watches only visibilitychange,
  // which the docked window never fires).
  const brief = useQuery({
    queryKey: ['bar', 'brief'],
    queryFn: ({ signal }) => client.request('GET', '/v1/commands/brief', BriefRead, { signal }),
    refetchInterval: BRIEF_MS,
  })
  const unread = brief.data?.unread === true
  const { refetch: refetchBrief } = brief
  const offline = list.error instanceof CoreError && list.error.status === 0
  const [line, setLine] = useState('')
  const [picked, setPicked] = useState(0)
  const [shown, setShown] = useState<Shown | null>(null)
  const [busy, setBusy] = useState<Busy | null>(null)
  /** The running Silas turn's own key, so one turn never shows another's portals. */
  const [turn, setTurn] = useState(0)
  // Asked while a Silas turn runs, and never again after it: only portals' names come back.
  const progress = useQuery({
    queryKey: ['bar', 'progress', turn],
    queryFn: ({ signal }) =>
      client.request('GET', '/v1/commands/plan/progress', TurnNow, { signal }),
    enabled: busy === 'silas',
    refetchInterval: PROGRESS_MS,
    gcTime: 0,
    retry: false,
  })
  /** Escape hid the list: it stays hidden until the line changes. */
  const [hidden, setHidden] = useState(false)
  const [fieldH, setFieldH] = useState(FIELD_MIN)
  /** Bumped when a reply's photo has loaded, so the window is measured again. */
  const [, setLoaded] = useState(0)
  const [entries, setEntries] = useState<Entry[]>([])
  const [plan, setPlan] = useState<PlanState | null>(null)
  const [chatOpen, setChatOpen] = useState(false)
  /** A turn that failed: said at the thread's foot until the next one. */
  const [chatError, setChatError] = useState<string | null>(null)
  /** "New chat" with a plan open asks once before it forgets. */
  const [confirmNew, setConfirmNew] = useState(false)
  /** "New chat" emptied the thread here: while it is empty it says so (#1069). */
  const [restarted, setRestarted] = useState(false)
  /**
   * The window has the keyboard, as its focus and blur say (#991). Without it a draft of more
   * than one line folds to one, so a prompt the owner left covers as little as it can.
   */
  const [hasKeys, setHasKeys] = useState(true)
  const folded = !hasKeys && line.includes('\n')
  const field = useRef<HTMLTextAreaElement>(null)
  const rows = useRef<HTMLUListElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const head = useRef<HTMLDivElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const pinned = useRef<HTMLDivElement>(null)
  const asked = useRef<string | undefined>(undefined)
  /** The plan whose Cancel is on its way to core, so a second press sends nothing. */
  const cancelling = useRef<number | null>(null)
  /**
   * Where the pointer was on the screen at the page's last mouse event, null before the first
   * (#988). A row is picked only by a pointer that moved on the screen: when the window grows
   * upward under a still cursor, WebView2 reports a move at new client coordinates over the row
   * now under it, at the same screen position.
   */
  const pointer = useRef<{ x: number; y: number } | null>(null)
  const keys = useRef(0)
  /** Bumped by each command run and each turn, so a late brief never wipes what they show. */
  const runs = useRef(0)
  const seeded = useRef(false)
  const nextKey = () => ++keys.current
  const slash = isSlash(line)
  const matches = useMemo(
    () => (slash ? matching(list.data?.commands ?? [], line) : []),
    [list.data, line, slash],
  )
  const listed = busy === null && shown === null && !hidden && matches.length > 0
  const pending = canSave(plan) ? plan : null
  /** The chat is what shows above the row: open, and no list or command's result in its place. */
  const chatShown = chatOpen && !listed && shown === null
  const place = placeOf(useSyncExternalStore(onShellSays, shellSaid))
  const hasChat = entries.length > 0 || plan !== null

  // What core remembers is the thread the window opens with, once. If the owner already said
  // something before the read came back, the page keeps what it has: core's read may hold that
  // very turn, and a turn must never show twice. The older turns are back on the next open.
  useEffect(() => {
    const data = remembered.data
    if (data === undefined || seeded.current) return
    seeded.current = true
    setEntries((now) =>
      now.length > 0
        ? now
        : data.turns.map((t) => ({
            key: nextKey(),
            kind: t.who === 'core' ? ('note' as const) : t.who,
            text: t.text,
          })),
    )
    setPlan((now) => now ?? (data.plan === null ? null : nextPlan(data.plan, 0, null)))
  }, [remembered.data])

  // An unread brief joins the thread's foot once, after the thread was read: one core already
  // remembered when the window opened is there, and is not added twice.
  const briefAt = useRef<string | null>(null)
  useEffect(() => {
    const b = brief.data
    if (b?.unread !== true || b.at === null || b.text === null) return
    if (!seeded.current || briefAt.current === b.at) return
    briefAt.current = b.at
    const text = b.text
    setEntries((now) =>
      now.some((e) => e.kind === 'silas' && e.text === text)
        ? now
        : [...now, { key: nextKey(), kind: 'silas', text }],
    )
  }, [brief.data, remembered.data])

  // The chat shown with an unread brief in it marks it read: the row's control and the strip's
  // ticker stop naming it (core publishes the scene again). A mark that failed is sent again on
  // the next read that still says unread (its time is a dep), not only when the chat reopens.
  const briefReadAt = brief.dataUpdatedAt
  useEffect(() => {
    if (!chatShown || !unread) return
    void client
      .request('POST', '/v1/commands/brief/read', BriefMarked, { body: {} })
      .then(() => refetchBrief())
      .catch(() => undefined)
  }, [chatShown, unread, briefReadAt, client, refetchBrief])

  // The window getting the keyboard asks for the brief again, and opens the chat with it while
  // it is unread: the strip's "Weekly report from Silas" gives it the keyboard, maybe before the
  // minute's ask has seen the brief. The brief's coming alone never opens it, and nor does an
  // answer that comes after the owner ran a command or asked Silas: what that shows stays.
  useEffect(() => {
    const onFocus = () => {
      const at = runs.current
      void refetchBrief().then((r) => {
        if (r.data?.unread !== true || runs.current !== at) return
        setChatOpen(true)
        setShown(null)
        setHidden(true)
      })
    }
    window.addEventListener('focus', onFocus)
    return () => {
      window.removeEventListener('focus', onFocus)
    }
  }, [refetchBrief])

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

  // The field is as tall as its text, from one line to six; past that it scrolls. A folded draft
  // is one line, at its start; nothing of it is lost, and it opens again with the keyboard.
  useLayoutEffect(() => {
    const el = field.current
    if (el === null) return
    if (folded) {
      el.style.height = `${String(FIELD_MIN)}px`
      el.style.overflowY = 'hidden'
      el.scrollTop = 0
      setFieldH(FIELD_MIN)
      return
    }
    el.style.height = 'auto'
    const wanted = el.scrollHeight + FIELD_BORDER
    const h = Math.min(Math.max(wanted, FIELD_MIN), FIELD_MAX)
    el.style.height = `${String(h)}px`
    el.style.overflowY = wanted > FIELD_MAX ? 'auto' : 'hidden'
    setFieldH(h)
  }, [line, folded])

  // The page says what it needs: its row as tall as the field, and what is above it. Measured
  // after every render: a list's or a result's height is its content's. The chat has a place
  // (#1028): the whole room while the shell says the console is open, as a body has the pane;
  // closed, at least CHAT_MIN, growing with its head, its whole thread and the pinned plan to
  // the room, each of which scrolls once the shell has given all it can. Where that goes is the
  // shell's to say (#1004).
  useLayoutEffect(() => {
    let content = 0
    if (chatShown) {
      content =
        (head.current?.offsetHeight ?? 0) +
        (log.current?.scrollHeight ?? 0) +
        (pinned.current?.scrollHeight ?? 0)
    } else if (inner.current !== null) {
      content = inner.current.scrollHeight
    }
    const row = ROW_H - FIELD_MIN + fieldH
    const above = chatShown
      ? place.open
        ? place.most
        : Math.min(Math.max(content + ABOVE_EDGE, CHAT_MIN), place.most)
      : content === 0
        ? 0
        : Math.min(content + ABOVE_EDGE, ABOVE_MAX)
    const want = row <= ROW_H && above === 0 ? null : { row, above }
    const key = JSON.stringify(want)
    if (key === asked.current) return
    asked.current = key
    shell.grow(want)
  })

  // The newest entry is in view: after a turn, a Save, when the chat opens, and when a plan
  // comes or goes under the thread.
  useEffect(() => {
    const el = log.current
    if (chatShown && el !== null) el.scrollTop = el.scrollHeight
  }, [chatShown, entries.length, busy, chatError, plan?.id])

  // It stays in view while the thread's box changes size: a plan pinned under it takes room at
  // once, and the shell gives the window its new height a moment later, so without this the
  // answer the plan belongs to sat cut off behind it. Only while the owner is at the newest
  // entry: a thread scrolled back to read stays where it is.
  useEffect(() => {
    const el = log.current
    if (!chatShown || el === null || typeof ResizeObserver === 'undefined') return
    let atEnd = true
    const onScroll = () => {
      atEnd = el.scrollHeight - el.scrollTop - el.clientHeight <= AT_END_PX
    }
    const sized = new ResizeObserver(() => {
      if (atEnd) el.scrollTop = el.scrollHeight
    })
    el.addEventListener('scroll', onScroll, { passive: true })
    sized.observe(el)
    return () => {
      el.removeEventListener('scroll', onScroll)
      sized.disconnect()
    }
  }, [chatShown])

  // The window got the keyboard (the owner's click, the hotkey, the strip's control): typing
  // goes to the field. Losing it folds a long draft (#991); the page never takes it back itself.
  useEffect(() => {
    const onFocus = () => {
      setHasKeys(true)
      if (document.activeElement === document.body) field.current?.focus()
    }
    const onBlur = () => {
      setHasKeys(false)
    }
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  /** Changes the open plan, if it is still the one with this id. */
  const patchPlan = (id: number, patch: (p: PlanState) => PlanState) => {
    setPlan((p) => (p?.id === id ? patch(p) : p))
  }

  /** One command. `typed` says whether the line goes after it worked: a failure keeps it. */
  const run = async (command: string, arg: string, typed: boolean) => {
    runs.current += 1
    setBusy('command')
    try {
      const reply = await client.request('POST', '/v1/commands/run', Reply, {
        body: { command, arg },
      })
      // The reply shows in the chat's place and never joins it; the chat and its plan are kept.
      setShown({ kind: 'reply', reply })
      if (typed) setLine('')
    } catch (err) {
      setShown({ kind: 'error', text: err instanceof CoreError ? err.message : String(err) })
    } finally {
      setBusy(null)
      setPicked(0)
      setHidden(false)
    }
  }

  /**
   * One turn of Silas (#975, #1001): the line leaves the field as it joins the thread (#1350),
   * the answer comes after it, and the open plan is whatever core says it is now. A failure takes
   * the line back out of the thread and puts it back in the field as it was typed, so nothing is
   * lost; the field is read-only meanwhile, so nothing typed can be overwritten by it.
   */
  const ask = async (typed: string) => {
    const text = typed.trim()
    const mine = nextKey()
    runs.current += 1
    setChatOpen(true)
    setShown(null)
    setChatError(null)
    setConfirmNew(false)
    setEntries((now) => [...now, { key: mine, kind: 'owner', text }])
    setLine('')
    setTurn(mine)
    setBusy('silas')
    try {
      const a = await client.request('POST', '/v1/commands/plan', PlanAnswer, { body: { text } })
      setEntries((now) => [...now, { key: nextKey(), kind: 'silas', text: a.text, usd: a.usd }])
      setPlan((before) =>
        a.plan === null ? null : nextPlan(a.plan, a.usd, canSave(before) ? before : null),
      )
    } catch (err) {
      setEntries((now) => now.filter((e) => e.key !== mine))
      setLine(typed)
      setChatError(err instanceof CoreError ? err.message : String(err))
    } finally {
      setBusy(null)
      setPicked(0)
      setHidden(false)
    }
  }

  /** The owner's Save: the ticked items' numbers, and each one's result back. No AI. */
  const save = async (p: PlanState) => {
    // A Cancel waiting on core holds the plan: no Save under it, by button or Ctrl+Enter.
    if (p.saving || p.ticked.length === 0 || cancelling.current === p.id) return
    const keep = [...p.ticked].sort((a, b) => a - b)
    // The kept items the owner ticked "Without asking" for (ADR-0082): their tick, sent as is.
    const ok = okOf(p)
    patchPlan(p.id, (now) => ({ ...now, saving: true, error: null }))
    try {
      const path = `/v1/commands/plan/${String(p.id)}/run`
      const body = ok.length === 0 ? { keep } : { keep, ok }
      const { results } = await client.request('POST', path, PlanRun, { body })
      // Its results show in the thread, and the panel goes.
      const saved: PlanState = {
        ...p,
        saving: false,
        results: new Map(results.map((r) => [r.n, { ok: r.ok, message: r.message }])),
      }
      setEntries((now) => [...now, { key: nextKey(), kind: 'saved', plan: saved }])
      setPlan((now) => (now?.id === p.id ? null : now))
    } catch (err) {
      // Used, cancelled, changed or past its time: core has no such plan to run any more.
      const gone = err instanceof CoreError && (err.status === 409 || err.status === 404)
      patchPlan(p.id, (now) => ({
        ...now,
        saving: false,
        gone,
        error: gone ? null : err instanceof CoreError ? err.message : String(err),
      }))
    }
  }
  /**
   * The owner's Cancel: the plan ends in core, and nothing of it can be saved after this. The
   * thread says so only once core has (or has no such plan any more). A cancel that failed keeps
   * the plan, saying it was not cancelled: core still holds it, and the next turn adds to it.
   */
  const cancel = async (p: PlanState) => {
    if (cancelling.current === p.id) return
    cancelling.current = p.id
    patchPlan(p.id, (now) => ({ ...now, error: null }))
    try {
      const path = `/v1/commands/plan/${String(p.id)}/cancel`
      await client.request('POST', path, Cancelled, { body: {} })
    } catch (err) {
      // Used, cancelled, changed or past its time: core has no such plan to cancel any more.
      const gone = err instanceof CoreError && (err.status === 409 || err.status === 404)
      if (!gone) {
        const why = err instanceof CoreError ? err.message : String(err)
        patchPlan(p.id, (now) => ({ ...now, error: `Not cancelled: ${why}` }))
        return
      }
    } finally {
      cancelling.current = null
    }
    setPlan((now) => (now?.id === p.id ? null : now))
    setEntries((now) => [
      ...now,
      { key: nextKey(), kind: 'note', text: 'Cancelled. Nothing was saved.' },
    ])
  }

  /** Closes what is above the row. The thread and the plan are kept, here and in core. */
  const closeAbove = () => {
    setShown(null)
    setChatOpen(false)
    setConfirmNew(false)
    setHidden(true)
  }

  /**
   * "New chat": core forgets the thread and cancels the plan that waits; the page follows. The
   * chat stays open and empty, with one quiet line that says so, and the keyboard stays in the
   * field, so the next line starts the new thread in the same place (#1069).
   */
  const newChat = async () => {
    setConfirmNew(false)
    try {
      await client.request('POST', '/v1/commands/chat/reset', ChatReset, { body: {} })
      setEntries([])
      setPlan(null)
      setChatError(null)
      setRestarted(true)
      // A brief still unread went with the chat (#147).
      void refetchBrief()
    } catch (err) {
      setChatError(err instanceof CoreError ? err.message : String(err))
    }
    field.current?.focus()
  }

  // Wherever the focus is, the field, a box or a button: Ctrl+Enter saves the open plan while
  // the field is empty (savesPlan) and nothing is answering, and Escape closes what is above the
  // row and gives the keyboard back. The line, the thread and the plan stay. The field is empty
  // while Silas works (#1350), so the Ctrl+Enter that sent a correction never also saves the plan
  // it corrects.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      // The Escape that cancels an input method's composition is the composition's.
      if (e.isComposing) return
      const saving = e.key === 'Enter' && e.ctrlKey && pending !== null && chatShown
      if (saving && busy === null && savesPlan(line)) {
        e.preventDefault()
        void save(pending)
        return
      }
      if (e.key !== 'Escape') return
      e.preventDefault()
      closeAbove()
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
    // Ctrl+Enter on an empty field under an open plan is its Save (above), never a turn.
    if (e.ctrlKey && pending !== null && chatShown && savesPlan(line)) return
    const text = line.trim()
    // An empty field has nothing to run and nothing to say; a second Enter waits for the first.
    if (busy !== null || text === '') return
    // With no core nothing is sent, and the line stays.
    if (offline) return
    if (!slash) {
      void ask(line)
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
      ? workingOn(progress.data?.running === true ? progress.data.portals : [])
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
            // Only a mouse that moves on the screen picks a row: when the arrows scroll the list,
            // or the window grows, under a still cursor the browser reports the row now under
            // it, and the pick must not jump there (#988). The page's own handler (below)
            // keeps the position after this one has compared it.
            onMouseMove={(e) => {
              const at = pointer.current
              if (at === null || (at.x === e.screenX && at.y === e.screenY)) return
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
  } else if (busy === null && shown !== null) {
    above = (
      <Result
        shown={shown}
        // As Escape closes it, without giving the keyboard anywhere; the line stays.
        onClose={closeAbove}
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
  } else if (chatShown) {
    above = (
      <section className={styles.chat} aria-label="Chat with Silas">
        <div className={styles.chatHead} ref={head}>
          <span className={styles.cap}>Silas</span>
          {confirmNew ? (
            <span className={styles.chatAsk} role="alert">
              {NEW_CHAT_ASK}
              <Button onClick={() => void newChat()}>Yes, new chat</Button>
              <Button
                onClick={() => {
                  setConfirmNew(false)
                }}
              >
                Keep it
              </Button>
            </span>
          ) : (
            <span className={styles.chatTools}>
              <Button
                disabled={busy !== null || !hasChat}
                // One confirm when a list waits: forgetting the chat cancels it.
                onClick={() => {
                  if (pending !== null) setConfirmNew(true)
                  else void newChat()
                }}
              >
                New chat
              </Button>
              <Button
                aria-label="Close"
                title="Close (Esc)"
                // Closes the chat without moving the keyboard anywhere; the thread is kept.
                onClick={closeAbove}
              >
                ✕
              </Button>
            </span>
          )}
        </div>
        <div className={styles.thread} role="log" aria-label="The conversation" ref={log}>
          {restarted && entries.length === 0 && (
            // In a core note's style, and no entry of the conversation: the next line replaces it.
            <p className={styles.entry} data-who="core">
              {NEW_CHAT_LINE}
            </p>
          )}
          {entries.map((e) => (
            <ThreadEntry key={e.key} entry={e} />
          ))}
          {busy === 'silas' && (
            // Under the owner's line until the answer takes its place; the row keeps its own.
            <p className={styles.working} role="status">
              {WORKING}
            </p>
          )}
          {chatError !== null && (
            <p className={styles.error} role="alert">
              {chatError}
            </p>
          )}
        </div>
        {plan !== null && (
          <div className={styles.pinned} ref={pinned}>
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
              onOk={(n, on) => {
                patchPlan(plan.id, (p) => ({
                  ...p,
                  ok: on
                    ? [...(p.ok ?? []).filter((t) => t !== n), n]
                    : (p.ok ?? []).filter((t) => t !== n),
                }))
              }}
              onSave={() => void save(plan)}
              onCancel={() => {
                void cancel(plan)
                field.current?.focus()
              }}
              onDismiss={() => {
                setPlan(null)
                field.current?.focus()
              }}
            />
          </div>
        )}
      </section>
    )
  }

  // How many items wait for a Save, for the row's control while the chat is closed.
  const toSave = pending === null ? 0 : waiting(pending.items).length
  return (
    // The row comes first, so Tab goes from the field up into the chat's boxes; the page draws
    // it at the foot (Bar.module.css).
    <div
      className={styles.bar}
      // Where the pointer is on the screen, kept after a row's own handler has compared it
      // (#988): a press into the field counts, so a list that opens under it picks nothing.
      onMouseMove={(e) => {
        pointer.current = { x: e.screenX, y: e.screenY }
      }}
      onMouseDown={(e) => {
        pointer.current = { x: e.screenX, y: e.screenY }
      }}
    >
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
            // A command's result goes when the owner types on; the chat stays as it is.
            setShown(null)
            setHidden(false)
          }}
          onKeyDown={onKey}
        />
        {folded && (
          <span className={styles.more} aria-hidden="true">
            …
          </span>
        )}
        {status !== null && (
          <span className={styles.status} role="status" data-offline={offline}>
            {status}
          </span>
        )}
        {!chatOpen && hasChat && (
          <Button
            title="Open the chat with Silas"
            onClick={() => {
              setChatOpen(true)
              setShown(null)
              setHidden(true)
              field.current?.focus()
            }}
          >
            {toSave > 0 ? `Chat · ${String(toSave)} to save` : unread ? BRIEF_LABEL : 'Chat'}
          </Button>
        )}
      </div>
      {/* The room the shell leaves the console's strip (#1004): nothing of the page is here. */}
      {above !== null && <div className={styles.hole} aria-hidden="true" />}
      {above !== null && (
        <div className={styles.above} data-chat={chatShown}>
          <div className={styles.aboveInner} ref={inner}>
            {above}
          </div>
        </div>
      )}
    </div>
  )
}

/** One entry of the thread: who said it, and the words. */
function ThreadEntry({ entry }: { entry: Entry }) {
  if (entry.kind === 'saved') {
    return (
      <div className={styles.entry} data-who="core" role="article">
        <PlanView plan={entry.plan} />
      </div>
    )
  }
  if (entry.kind === 'note') {
    return (
      <p className={styles.entry} data-who="core" role="article">
        {entry.text}
      </p>
    )
  }
  if (entry.kind === 'owner') {
    return (
      <p className={styles.entry} data-who="owner" role="article" aria-label="You">
        {entry.text}
      </p>
    )
  }
  return (
    <div className={styles.entry} data-who="silas" role="article" aria-label="Silas">
      <LightMarkdown text={entry.text} />
      {entry.usd !== undefined && <p className={styles.cost}>Silas · {cost(entry.usd)}</p>}
    </div>
  )
}

/**
 * A command's result with its close control at the top right (#991), as the chat's head has
 * one (#1013): the mouse alone puts it away.
 */
function Result({
  shown,
  onButton,
  onLoad,
  onClose,
}: {
  shown: Shown
  onButton: (slash: string) => void
  onLoad: () => void
  onClose: () => void
}) {
  return (
    <div className={styles.result}>
      <ResultBody shown={shown} onButton={onButton} onLoad={onLoad} />
      <Button
        className={styles.resultClose}
        aria-label="Close"
        title="Close (Esc)"
        onClick={onClose}
      >
        ✕
      </Button>
    </div>
  )
}

function ResultBody({
  shown,
  onButton,
  onLoad,
}: {
  shown: Shown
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
