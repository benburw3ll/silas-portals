// To-do in Telegram (ADR-0014), answered by core without Silas, so it costs no AI except a photo.
// - /todo: today's list (ADR-0055): what is on now or next, with buttons, the rest planned for
//   today, the carried ones as one group with Keep all and Backlog all, and what is done today,
//   then a Backlog button. Carry-over sends nothing by itself: this reply is where it shows.
// - /todo add <line>: quick add ("sort the mail 15m #home tomorrow", quick.ts), on today unless
//   the line ends in a day word or "backlog".
// - /todo backlog: the Backlog, each task with its timer length and a start button.
// - /todo start [<id> [<minutes>] | <line>], done [<id>], skip <id>, stop [done], more [<n>],
//   break [<n>], close, settle keep|backlog, addphoto <suggestion id> [go], photoroom <photo id>
//   <n> <check>: the buttons' commands. They carry ids (and a room's place in the list with the
//   end of its id, since two ids don't fit Telegram's 64 bytes); every old button's command
//   still answers.
// - The words "todo", "to do", "to-do" or "tasks" sent alone are claimed: they answer /todo.
// - /todo shop: the shopping list, each line's cheapest store and price from Deals when known, a
//   tick button per line (/todo shop got <id>) and "Look up prices" (/todo shop lookup) when some
//   have none; /todo shop add milk, eggs x2 adds (quick.ts). "shopping list" alone answers it.
// - A photo is claimed (ADR-0057, point 8) when its caption starts with "todo", "to do", "to-do"
//   or "tasks" (the rest is the question), or holds "todo", "to-do" or "to do list" as whole
//   words anywhere (the whole caption is the question). It takes photo.ts's one path: the photo
//   is kept with the room the caption names (room-photos.ts), Claude reads it (capped), and the
//   reply lists the numbered tasks first, then the tips, and says nothing is added yet: the owner
//   works the list out with Silas (suggestions.ts). "Add these" and "Start the first one" add it
//   as it then stands, in the photo's room. Rooms set up and none named: "Which room is this?".
import {
  ActionError,
  defineCommand,
  type CommandButton,
  type CommandReply,
  type PluginContext,
} from '@silas/sdk'
import { MAX_BLOCK_MINUTES, STARTER_MINUTES, type ShopPriceLine } from '../contract.ts'
import { formatMoney, times } from '../money.ts'
import { parseQuickAdd, parseShopAdd, whenToDay } from '../quick.ts'
import { blockOf, grouped, pickedRows, rotationState, type RotationState } from './board.ts'
import { dailyLine } from './daily.ts'
import { lookUpPrices, shopPrices } from './prices.ts'
import { getSettings } from './settings.ts'
import { addShopItems, setBought, shoppingList } from './shopping.ts'
import { photoToList, type PhotoOutcome } from './photo.ts'
import { placePhoto, roomFromWords } from './room-photos.ts'
import {
  addTask,
  allAreas,
  allRooms,
  settleCarried,
  skipTask,
  type AreaRow,
  type RoomRow,
  type SessionRow,
  type TaskRow,
} from './store.ts'
import { addSuggestion, type SuggestionAdded } from './suggestions.ts'
import { clock, duration } from './time.ts'
import {
  closeDay,
  extendBlock,
  finishTask,
  pauseBlock,
  resumeBlock,
  startBlock,
  stopBlock,
  takeBreak,
} from './timers.ts'
import { dot, nextWords, pausedWords, plannedWords, startedText } from './words.ts'

/** A photo's question, after its caption's first word. */
const CAPTION = /^(?:todo|to do|to-do|tasks)(?![\p{L}\p{N}_-])[\s:,.!?-]*(.*)$/isu
/** The words that claim a photo anywhere in its caption: never "to do" alone ("what to do?"). */
const CAPTION_ANYWHERE = /(?<![\p{L}\p{N}_-])(?:todo|to-do|to\s+do\s+list)(?![\p{L}\p{N}_-])/iu
/** The words claimed alone. */
const CLAIMED = new Set(['todo', 'to do', 'to-do', 'tasks'])
/** The words claimed alone for the shopping list. */
const CLAIMED_SHOP = new Set(['shopping list', 'my shopping list'])
const ID = /^[0-9a-f-]{36}$/i
const MINUTES = /^\d{1,3}$/

const ADD_HINT = 'Add one like this: `/todo add sort the mail 15m #home`'
const BACKLOG_HINT = 'End a line with "backlog" to put it there: `/todo add sort the shed backlog`'
const SHOP_HINT = 'Add some like this: `/todo shop add milk, eggs x2`'
/** The most tick buttons one reply carries. */
const MAX_SHOP_BUTTONS = 20
/** The most lines one part of /todo lists, and the most start buttons the Backlog's reply has. */
const MAX_LINES = 10
const MAX_BACKLOG = 15
/** How much of a title a button shows. */
const BUTTON_TITLE = 32

const SHOW_TODAY: CommandButton = { text: "Today's list", command: '/todo' }
const SHOW_BACKLOG: CommandButton = { text: 'Backlog', command: '/todo backlog' }
const SETTLE_BUTTONS: CommandButton[] = [
  { text: 'Keep all', command: '/todo settle keep' },
  { text: 'Backlog all', command: '/todo settle backlog' },
]
const PHOTO_FAILED = "⚠️ Couldn't read that photo. Try again in a moment."
const NO_LIST = "I couldn't make a list of it just now. Send it again in a moment."
const NOTHING_ADDED =
  'Nothing is on your list yet. Say what to change ("drop 2", "make 3 ten minutes") or "add them".'
const LIST_GONE = "That photo's list is gone. Send the photo again."
/** Room buttons per row under "Which room is this?". */
const ROOMS_PER_ROW = 3

/**
 * The question a photo's caption asks, or null when the photo isn't To-do's: the rest after a
 * first keyword, or the whole caption when it names the list anywhere. Pure and fast: no database.
 */
export function photoQuestion(caption: string): string | null {
  const text = caption.trim()
  const m = CAPTION.exec(text)
  if (m !== null) return (m[1] ?? '').trim()
  return CAPTION_ANYWHERE.test(text) ? text : null
}

/** Whether a whole message is one of the words To-do answers. */
export const claimsText = (text: string): boolean => CLAIMED.has(bare(text))

/** Whether a whole message asks for the shopping list. */
export const claimsShopping = (text: string): boolean => CLAIMED_SHOP.has(bare(text))

function bare(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ')
}

const minutesArg = (s: string | undefined): number | undefined => {
  if (s === undefined || !MINUTES.test(s)) return undefined
  const n = Number(s)
  return n >= 1 && n <= MAX_BLOCK_MINUTES ? n : undefined
}

const colorOf = (areas: readonly AreaRow[], id: string | null) =>
  areas.find((a) => a.id === id)?.color ?? null

/** Buttons for a pick: Start, Just 5 min, Not now, Done. */
function pickButtons(task: TaskRow, minutes: number): CommandButton[][] {
  const start = [{ text: `Start ${String(minutes)} min`, command: `/todo start ${task.id}` }]
  if (minutes > STARTER_MINUTES) {
    start.push({
      text: `Just ${String(STARTER_MINUTES)} min`,
      command: `/todo start ${task.id} ${String(STARTER_MINUTES)}`,
    })
  }
  return [
    start,
    [
      { text: 'Not now', command: `/todo skip ${task.id}` },
      { text: 'Done', command: `/todo done ${task.id}` },
    ],
  ]
}

const RUNNING_BUTTONS: CommandButton[][] = [
  [
    { text: 'Done', command: '/todo stop done' },
    { text: '+5 min', command: '/todo more' },
    { text: 'Stop here', command: '/todo stop' },
  ],
]
const PAUSED_BUTTONS: CommandButton[][] = [
  [
    { text: 'Resume', command: '/todo resume' },
    { text: 'Done', command: '/todo stop done' },
    { text: 'Stop here', command: '/todo stop' },
  ],
]
const PAUSED_BREAK_BUTTONS: CommandButton[][] = [
  [
    { text: 'Resume', command: '/todo resume' },
    { text: 'End break', command: '/todo stop' },
  ],
]
/** A paused block's buttons: a break has no task to mark done. */
const pausedButtons = (row: { kind: string }) =>
  row.kind === 'break' ? PAUSED_BREAK_BUTTONS : PAUSED_BUTTONS
/** A paused block in one line: "⏸ **Break**, paused, 3 min left." or the task with its colour. */
const pausedLine = (state: RotationState, row: SessionRow): string =>
  row.kind === 'break'
    ? `⏸ **Break**, ${pausedWords(row)}.`
    : `⏸ **Now:** ${dot(colorOf(state.areas, row.areaId))} ${row.title}, ${pausedWords(row)}`
const BREAK_BUTTONS: CommandButton[][] = [
  [
    { text: 'Start next', command: '/todo start' },
    { text: 'Done for today', command: '/todo close' },
  ],
]

/** "- 🟩 sort the mail (15 min)": a task with its colour and its timer's length. */
const taskLine = (state: RotationState, t: TaskRow): string =>
  `- ${dot(colorOf(state.areas, t.areaId))} ${t.title} (${duration(blockOf(t, state.areas, state.settings))})`

/** A titled part of a reply: its lines, at most MAX_LINES of them; nothing when it is empty. */
function part(title: string, rows: readonly TaskRow[], line: (t: TaskRow) => string): string[] {
  if (rows.length === 0) return []
  const more = rows.length > MAX_LINES ? ['- …'] : []
  return ['', title, ...rows.slice(0, MAX_LINES).map(line), ...more]
}

/**
 * /todo: today's list. What is on now (or next, with its buttons), the rest planned for today in
 * "what next" order, the carried ones as one group with Keep all and Backlog all, what is done
 * today, and a button that lists the Backlog. Nothing here is counted against the owner.
 */
async function nowReply(ctx: PluginContext, lead = ''): Promise<CommandReply> {
  const state = await rotationState(ctx)
  const g = grouped(state)
  const tz = ctx.owner().timeZone
  const head = lead === '' ? [] : [lead]
  const picks = pickedRows(state)
  const r = state.running
  const lines: string[] = []
  let buttons: CommandButton[][] = []
  // The task the first line is about, so it is not listed twice.
  let headId: string | null = null
  if (r != null && r.pausedAt !== null) {
    lines.push(pausedLine(state, r))
    buttons = pausedButtons(r)
    headId = r.taskId
  } else if (r?.kind === 'break') {
    lines.push(`☕ **Break** until ${clock(r.endsAt, tz)}.`)
    buttons = BREAK_BUTTONS
  } else if (r !== undefined) {
    const up = Date.parse(r.endsAt) <= ctx.now().getTime()
    const when =
      r.untimed !== 0
        ? `since ${clock(r.startedAt, tz)}`
        : up
          ? `time's up (${clock(r.endsAt, tz)})`
          : `until ${clock(r.endsAt, tz)}`
    lines.push(`⏱ **Now:** ${dot(colorOf(state.areas, r.areaId))} ${r.title}, ${when}`)
    buttons = RUNNING_BUTTONS
    headId = r.taskId
  } else if (state.day?.closedAt != null) {
    const line = await dailyLine(state.today, ctx)
    lines.push(`🌙 Done for today.${line === null ? '' : ` ${line}`} Rest counts too.`)
    buttons = [[{ text: 'One more', command: '/todo start' }]]
  } else if (picks[0] !== undefined) {
    const first = picks[0]
    const minutes = blockOf(first, state.areas, state.settings)
    lines.push(
      `**Next:** ${dot(colorOf(state.areas, first.areaId))} ${first.title} (${duration(minutes)})`,
    )
    buttons = pickButtons(first, minutes)
    headId = first.id
  } else if (state.tasks.some((t) => t.status === 'open')) {
    lines.push('All clear for today.')
  } else {
    lines.push(`Nothing on the bench. ${ADD_HINT}`)
  }
  const others = (rows: readonly TaskRow[]) => rows.filter((t) => t.id !== headId)
  lines.push(
    ...part('**On today**', others(g.today), (t) => taskLine(state, t)),
    ...part('**Carried over**', others(g.carried), (t) => taskLine(state, t)),
    ...part('**Done today**', g.done, (t) => `- ✓ ${t.title}`),
  )
  const cap = state.settings.dayCap
  const work = state.todaySessions.filter((s) => s.kind === 'work').length
  if (state.day?.closedAt == null && cap !== null && work >= cap) {
    lines.push('', "That's a full day of blocks. `/todo close` when you're ready.")
  }
  if (g.carried.length > 0) buttons = [...buttons, SETTLE_BUTTONS]
  if (g.backlog.length > 0) buttons = [...buttons, [SHOW_BACKLOG]]
  return { text: [...head, ...lines].join('\n'), buttons }
}

/** /todo backlog: the open tasks on no day, oldest first, each with its length and a start button. */
async function backlogReply(ctx: PluginContext): Promise<CommandReply> {
  const state = await rotationState(ctx)
  const { backlog } = grouped(state)
  if (backlog.length === 0) {
    return { text: `📥 The Backlog is empty. ${BACKLOG_HINT}`, buttons: [[SHOW_TODAY]] }
  }
  const shown = backlog.slice(0, MAX_BACKLOG)
  const more = backlog.length > MAX_BACKLOG ? ['- …'] : []
  const buttons: CommandButton[][] = shown.map((t) => {
    const minutes = blockOf(t, state.areas, state.settings)
    return [
      {
        text: `▶ ${String(minutes)} min · ${t.title.slice(0, BUTTON_TITLE)}`,
        command: `/todo start ${t.id}`,
      },
    ]
  })
  return {
    text: ['📥 **Backlog**', ...shown.map((t) => taskLine(state, t)), ...more].join('\n'),
    buttons: [...buttons, [SHOW_TODAY]],
  }
}

/** /todo settle keep|backlog: every carried task onto today, or into the Backlog. */
async function settleReply(ctx: PluginContext, choice: string | undefined): Promise<CommandReply> {
  const which = choice?.toLowerCase()
  if (which !== 'keep' && which !== 'backlog') return await nowReply(ctx)
  const n = await settleCarried(ctx, which)
  const lead =
    n === 0
      ? 'Nothing is carried over now.'
      : which === 'keep'
        ? 'Kept on today.'
        : 'In the Backlog.'
  return await nowReply(ctx, lead)
}

async function quickAdd(ctx: PluginContext, line: string): Promise<CommandReply> {
  const parsed = parseQuickAdd(line)
  if (parsed === null) return { text: `Add what? ${ADD_HINT}` }
  const today = ctx.dayOf()
  const { task: row, already } = await addTask(
    ctx,
    {
      title: parsed.title,
      area: parsed.area,
      minutes: parsed.minutes,
      day: parsed.when === null ? undefined : whenToDay(parsed.when, today),
    },
    'telegram',
  )
  const areas = await allAreas(ctx)
  const area = areas.find((a) => a.id === row.areaId)
  const minutes = blockOf(row, areas, await getSettings(ctx))
  const where = area === undefined ? '' : `, ${area.name}`
  // An open task with that title: nothing added, and it says which one it is.
  const lead = already ? 'Already on the list:' : 'Added:'
  return {
    text: `${lead} ${dot(area?.color)} **${row.title}** (${duration(minutes)}${where})${plannedWords(row.day, today)}.`,
    buttons: [[{ text: `Start ${String(minutes)} min`, command: `/todo start ${row.id}` }]],
  }
}

/** A line's name with how many: "eggs ×2". */
const shopName = (name: string, quantity: number) =>
  quantity > 1 ? `${name} ×${String(quantity)}` : name

/** " · Store A $5.58" when the line's cheapest price is known (times how many). */
const priceText = (line: ShopPriceLine | undefined): string =>
  line?.cheapest == null
    ? ''
    : ` · ${line.cheapest.store} ${formatMoney(times(line.cheapest.landed, line.quantity))}`

/**
 * /todo shop: the open lines with their cheapest store and price when Deals knows one, a button
 * each that ticks it bought, and "Look up prices" when some have none.
 */
async function shopReply(ctx: PluginContext, lead = ''): Promise<CommandReply> {
  const { items } = await shoppingList(ctx)
  const head = lead === '' ? [] : [lead]
  if (items.length === 0) {
    return { text: [...head, `🛒 The shopping list is empty. ${SHOP_HINT}`].join('\n') }
  }
  const prices = await shopPrices(ctx)
  const priced = new Map(prices.lines.map((l) => [l.id, l]))
  const lines = [
    '🛒 **Shopping list**',
    ...items.map((i) => `- ${shopName(i.name, i.quantity)}${priceText(priced.get(i.id))}`),
  ]
  const buttons: CommandButton[][] = items
    .slice(0, MAX_SHOP_BUTTONS)
    .map((i) => [
      { text: `✓ ${shopName(i.name, i.quantity).slice(0, 40)}`, command: `/todo shop got ${i.id}` },
    ])
  const unpriced = prices.lines.some((l) => !l.fresh && !l.looking)
  if (prices.available && unpriced) {
    buttons.push([{ text: 'Look up prices', command: '/todo shop lookup' }])
  }
  return { text: [...head, ...lines].join('\n'), buttons }
}

/** /todo shop's words: the list, add, and a tick button's "got <id>". */
async function shop(ctx: PluginContext, arg: string): Promise<CommandReply> {
  const trimmed = arg.trim()
  const [verb = '', ...words] = trimmed.split(/\s+/)
  switch (verb.toLowerCase()) {
    case '':
      return await shopReply(ctx)
    case 'add': {
      const lines = parseShopAdd(trimmed.slice(verb.length))
      if (lines.length === 0) return { text: `Add what? ${SHOP_HINT}` }
      const rows = await addShopItems(ctx, lines, 'telegram')
      const names = rows.map((r) => shopName(r.name, r.quantity)).join(', ')
      return await shopReply(ctx, `Added: ${names}.`)
    }
    case 'got': {
      const id = words[0]
      if (id === undefined || !ID.test(id)) return await shopReply(ctx)
      const row = await setBought(ctx, { id }, true)
      return await shopReply(ctx, `✅ Got **${row.name}**.`)
    }
    case 'lookup': {
      const { note } = await lookUpPrices(ctx)
      return await shopReply(ctx, note)
    }
    default:
      return await shopReply(ctx, `I didn't get that. ${SHOP_HINT}`)
  }
}

const tasksWord = (n: number) => `${String(n)} ${n === 1 ? 'task' : 'tasks'}`

/** "**Sweep the hall** is already on the list.", naming up to three, for a list with copies. */
function alreadyWords(rows: readonly TaskRow[]): string {
  const names = rows.map((t) => `**${t.title}**`)
  const shown =
    names.length > 3 ? [...names.slice(0, 3), `${String(names.length - 3)} more`] : names
  const list =
    shown.length === 1
      ? (shown[0] ?? '')
      : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1) ?? ''}`
  return `${list} ${rows.length === 1 ? 'is' : 'are'} already on the list.`
}

/**
 * "/todo addphoto <id> [go]": a photo's list onto the to-do list as it now stands (after the
 * owner's changes), in its room, through the same code as todo.suggestionAdd; with "go" its first
 * task started. A list added before adds nothing and says so.
 */
async function addPhoto(ctx: PluginContext, id: string, go: boolean): Promise<CommandReply> {
  let done: SuggestionAdded
  try {
    done = await addSuggestion(ctx, { id })
  } catch (err) {
    if (err instanceof ActionError && err.code === 'no_list') return { text: LIST_GONE }
    throw err
  }
  const s = done.suggestion
  const where = s.roomName === null ? '' : ` in **${s.roomName}**`
  const text = done.again
    ? 'Those are on your list already.'
    : [
        ...(done.added.length === 0 ? [] : [`Added ${tasksWord(done.added.length)}${where}.`]),
        ...(done.already.length === 0 ? [] : [alreadyWords(done.already)]),
      ].join(' ')
  const first = s.tasks[0]
  // A second press adds nothing and starts nothing: its first task may be running or done.
  if (!go || done.again || first === undefined)
    return { text, buttons: [[{ text: 'What now?', command: '/todo' }]] }
  const row = await startBlock(ctx, { title: first.title, source: 'photo' })
  return { text: `${text} ${startedText(row, ctx.owner().timeZone)}`, buttons: RUNNING_BUTTONS }
}

/**
 * "/todo photoroom <photo id> <n> <check>": the room button under "Which room is this?". The photo
 * and its list not added yet go in the owner's nth room, but only while that room's id still ends
 * in `check`: an old button pressed after the rooms changed is refused, never put elsewhere. One
 * line answers.
 */
async function photoRoom(
  ctx: PluginContext,
  id: string | undefined,
  nth: string | undefined,
  check: string | undefined,
): Promise<CommandReply> {
  const rooms = await allRooms(ctx)
  const room = nth !== undefined && /^\d{1,2}$/.test(nth) ? rooms[Number(nth) - 1] : undefined
  if (
    id === undefined ||
    !ID.test(id) ||
    room === undefined ||
    check?.toLowerCase() !== roomCheck(room)
  ) {
    return { text: "That room isn't on the list now. Tell me which room it is." }
  }
  await placePhoto(ctx, id, room.id)
  return { text: `Kept with **${room.name}**.` }
}

/**
 * A room's check on its button: its id's last characters. Four fit beside the photo's id and the
 * room's place within Telegram's 64 bytes ("wb:" included); six would not.
 */
const roomCheck = (room: RoomRow) => room.id.slice(-4).toLowerCase()

/** One button per room, a few to a row: the room's place and check, so the data fits. */
function roomButtons(photoId: string, rooms: readonly RoomRow[]): CommandButton[][] {
  const rows: CommandButton[][] = []
  rooms.forEach((r, i) => {
    const button = {
      text: r.name.slice(0, BUTTON_TITLE),
      command: `/todo photoroom ${photoId} ${String(i + 1)} ${roomCheck(r)}`,
    }
    if (i % ROOMS_PER_ROW === 0) rows.push([button])
    else rows.at(-1)?.push(button)
  })
  return rows
}

/**
 * A photo's reply: what happened first ("**Study** · photo kept."), the numbered list (chat memory
 * keeps a reply's first 500 characters, and Silas works from it), the tips, then that nothing is
 * added yet. "Which room is this?" when rooms are set up and none is named.
 */
function photoReply(out: PhotoOutcome, rooms: readonly RoomRow[]): CommandReply {
  const room = rooms.find((r) => r.id === out.photo.roomId)
  const head = room === undefined ? 'Photo kept.' : `**${room.name}** · photo kept.`
  const ask = room === undefined && rooms.length > 0
  const roomRows = ask ? roomButtons(out.photo.id, rooms) : []
  const askLines = ask ? ['', 'Which room is this?'] : []
  if (out.advice === null) {
    const why = out.error instanceof ActionError ? `⚠️ ${out.error.message}` : NO_LIST
    return { text: [`${head} ${why}`, ...askLines].join('\n'), buttons: roomRows }
  }
  const { summary, tips, tasks } = out.advice
  const lines = [summary === '' ? head : `${head} ${summary}`]
  if (tasks.length > 0) {
    lines.push(
      '',
      ...tasks.map(
        (t) =>
          `${String(t.n)}. ${t.title}${t.minutes === null ? '' : ` (${String(t.minutes)} min)`}`,
      ),
    )
  }
  if (tips.length > 0) lines.push('', ...tips.map((t) => `- ${t}`))
  if (tasks.length > 0) lines.push('', NOTHING_ADDED)
  const id = out.advice.id
  const buttons: CommandButton[][] =
    tasks.length === 0
      ? []
      : [
          [{ text: `Add these ${String(tasks.length)}`, command: `/todo addphoto ${id}` }],
          [{ text: 'Start the first one', command: `/todo addphoto ${id} go` }],
        ]
  return { text: [...lines, ...askLines].join('\n'), buttons: [...buttons, ...roomRows] }
}

/** The replies to /todo's words, each short. */
async function run(arg: string, ctx: PluginContext): Promise<CommandReply> {
  const trimmed = arg.trim()
  const [verb = '', ...words] = trimmed.split(/\s+/)
  const first = words[0]
  const tz = ctx.owner().timeZone
  switch (verb.toLowerCase()) {
    case '':
      return await nowReply(ctx)
    case 'add':
      return await quickAdd(ctx, trimmed.slice(verb.length))
    case 'backlog':
      return await backlogReply(ctx)
    case 'settle':
      return await settleReply(ctx, first)
    case 'shop':
      return await shop(ctx, trimmed.slice(verb.length))
    case 'start': {
      if (first === undefined) {
        const row = await startBlock(ctx, { source: 'telegram' })
        return { text: startedText(row, tz), buttons: RUNNING_BUTTONS }
      }
      if (ID.test(first)) {
        const minutes = minutesArg(words[1])
        const row = await startBlock(ctx, { id: first, minutes, source: 'telegram' })
        return { text: startedText(row, tz), buttons: RUNNING_BUTTONS }
      }
      // "/todo start sort the mail 15m #home": on that task, added if it is new.
      const parsed = parseQuickAdd(trimmed.slice(verb.length))
      if (parsed === null) return { text: `Start what? ${ADD_HINT}` }
      const row = await startBlock(ctx, {
        title: parsed.title,
        area: parsed.area ?? undefined,
        minutes: parsed.minutes ?? undefined,
        source: 'telegram',
      })
      return { text: startedText(row, tz), buttons: RUNNING_BUTTONS }
    }
    case 'done': {
      if (first === undefined || !ID.test(first)) return await stopped(ctx, 'done')
      const { task } = await finishTask(ctx, first)
      return await nowReply(ctx, `✅ Done: **${task.title}**.`)
    }
    case 'skip': {
      if (first === undefined || !ID.test(first)) return await nowReply(ctx)
      await skipTask(ctx, first)
      return await nowReply(ctx, 'Okay, later.')
    }
    case 'stop':
      return await stopped(ctx, first?.toLowerCase() === 'done' ? 'done' : 'stopped')
    case 'more': {
      const row = await extendBlock(ctx, minutesArg(first) ?? 5)
      return row.pausedAt === null
        ? {
            text: `More time on **${row.title}**. I'll ping at ${clock(row.endsAt, tz)}.`,
            buttons: RUNNING_BUTTONS,
          }
        : {
            text: `More time on **${row.title}**, ${pausedWords(row)}.`,
            buttons: pausedButtons(row),
          }
    }
    case 'pause': {
      const row = await pauseBlock(ctx)
      return { text: `⏸ **${row.title}**, ${pausedWords(row)}.`, buttons: pausedButtons(row) }
    }
    case 'resume': {
      const row = await resumeBlock(ctx)
      const until = row.untimed !== 0 ? '' : `, until ${clock(row.endsAt, tz)}`
      return {
        text: `▶ Back on **${row.title}**${until}.`,
        buttons: row.kind === 'break' ? BREAK_BUTTONS : RUNNING_BUTTONS,
      }
    }
    case 'break': {
      const row = await takeBreak(ctx, minutesArg(first))
      return { text: startedText(row, tz), buttons: BREAK_BUTTONS }
    }
    case 'close': {
      const { line } = await closeDay(ctx)
      return { text: `🌙 Done for today. ${line} Rest counts too.` }
    }
    case 'addphoto':
      if (first === undefined) return { text: LIST_GONE }
      return await addPhoto(ctx, first, words[1]?.toLowerCase() === 'go')
    case 'photoroom':
      return await photoRoom(ctx, first, words[1], words[2])
    default:
      return await nowReply(ctx, `I didn't get that. ${ADD_HINT}`)
  }
}

async function stopped(ctx: PluginContext, outcome: 'done' | 'stopped'): Promise<CommandReply> {
  const { ended, next } = await stopBlock(ctx, outcome)
  if (ended === null) return await nowReply(ctx, 'No timer is running.')
  const head = outcome === 'done' ? `✅ Done: **${ended.title}**.` : `Stopped **${ended.title}**.`
  const { breakMinutes } = await getSettings(ctx)
  const buttons: CommandButton[][] = [
    [
      ...(next === undefined ? [] : [{ text: 'Start next', command: '/todo start' }]),
      { text: `Break ${String(breakMinutes)} min`, command: '/todo break' },
    ],
    [{ text: 'Done for today', command: '/todo close' }],
  ]
  return { text: `${head} ${nextWords(next)}`, buttons }
}

/** Errors the owner should read come back as the reply; anything else is core's to log. */
async function answering(work: () => Promise<CommandReply>): Promise<CommandReply> {
  try {
    return await work()
  } catch (err) {
    if (err instanceof ActionError) return { text: `⚠️ ${err.message}` }
    throw err
  }
}

export const todoCommand = defineCommand({
  command: 'todo',
  description:
    'To-do: today\'s list with a timer, the Backlog (/todo backlog) and the shopping list (/todo shop). Sending "todo" alone works too.',
  // A photo's tips take one Claude call.
  timeoutMs: 90_000,
  claim: (text) => (claimsText(text) ? '' : claimsShopping(text) ? 'shop' : null),
  run: async (arg, ctx) => await answering(() => run(arg, ctx)),
  photo: {
    claim: (photo) => photoQuestion(photo.caption),
    run: async (question, photo, ctx) => {
      // The room from the owner's own words, never from the picture.
      const rooms = await allRooms(ctx)
      let out: PhotoOutcome
      try {
        out = await photoToList(ctx, {
          data: photo.data,
          width: photo.width,
          height: photo.height,
          question,
          source: 'telegram',
          roomId: roomFromWords(photo.caption, rooms),
        })
      } catch (err) {
        // Keeping it failed: nothing was kept.
        if (err instanceof ActionError) return { text: `⚠️ ${err.message}` }
        ctx.log.warn({ error: err instanceof Error ? err.name : 'unknown' }, 'photo failed')
        return { text: PHOTO_FAILED }
      }
      ctx.log.info(
        {
          photo: out.photo.id,
          inRoom: out.photo.roomId !== null,
          tips: out.advice?.tips.length ?? 0,
          tasks: out.advice?.tasks.length ?? 0,
        },
        'photo read',
      )
      return photoReply(out, rooms)
    },
  },
})
