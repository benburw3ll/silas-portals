// The proposals inbox in Telegram (#148), to docs/design/v1-screens.md section 4: one message
// per proposal (the title in bold, "Why: …", "Change: …", the time left in italics) with
// Approve · Edit · Decline through #86's confirm module, whose press runs once. Approve here is
// one of the two doors that apply a proposal; the hub's admin route is the other. A decision in
// the hub, a supersede or expiry edits the message, so the two doors never disagree.
//
// Edit asks "What should change?"; the owner's next message within 10 minutes goes to Silas
// with the proposal attached, and Silas answers with a revision (`replaces`). The window is kept
// in memory: a restart forgets it, and the next message is an ordinary one.
//
// A kind with its own buttons (#513, the quiet check's `checkin`) gets them in place of
// Approve, Edit and Decline: an approving one approves with it as the choice, a declining one
// declines. After Make it easier, from either door, the message asks what would help, and the
// owner's next message within 10 minutes goes to Silas with the portal's id attached.
//
// Logs hold ids and kinds, never a title, a why or a payload.
import { z } from 'zod'
import type { ConfirmButton, ConfirmService } from '../confirm/service.ts'
import { NEUTRAL_PROPOSAL, type Consent } from '../consent/consent.ts'
import { errFields, type Logger } from '../log.ts'
import { PROPOSAL_KINDS } from '../proposals/kinds.ts'
import { PROPOSAL_TTL_MS, ProposalError, type ProposalService } from '../proposals/service.ts'
import type { ProposalRow } from '../proposals/store.ts'
import { changeLine } from '../proposals/words.ts'
import { LIGHT_RULE_ACTION, PROPOSE_ACTION } from '../assistant/prompt.ts'
import { toolName } from '../plugins/tools.ts'
import type { TelegramClient } from './client.ts'
import { esc, sendReply, type Reply } from './format.ts'

export const PROPOSAL_KIND = 'proposal'

export const PROPOSAL_BUTTONS: readonly ConfirmButton[] = [
  { id: 'approve', text: 'Approve' },
  { id: 'edit', text: 'Edit' },
  { id: 'decline', text: 'Decline' },
]

/** How long after Edit the owner's next message goes to Silas with the proposal. */
export const EDIT_WINDOW_MS = 10 * 60_000
export const EDIT_QUESTION =
  'What should change? Reply within 10 minutes. /proposals shows its buttons again.'
export const EMPTY_LINE = 'No experiments waiting for your yes.'

const Payload = z.object({ proposal: z.int() })
/** The question kind of a proposal kind with its own buttons (#513). */
const ownKind = (kind: string): string => `${PROPOSAL_KIND}:${kind}`
/** The choice that asks what would help (#513). */
export const EASIER = 'easier'
/** What the message asks after Make it easier. */
export const easierQuestion = (name: string): string =>
  `What would make ${name} easier? Reply within 10 minutes.`
const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS

/** "Expires in 7 days", "Expires in 1 day", "Expires today". */
export function expiresLine(expires: string, now: Date): string {
  // An hour's grace, so a message sent a moment after the proposal still says 7 days.
  const days = Math.floor((Date.parse(expires) - now.getTime() + HOUR_MS) / DAY_MS)
  if (days < 1) return 'Expires today'
  return `Expires in ${String(days)} day${days === 1 ? '' : 's'}`
}

/**
 * The message's four lines, as HTML: everything from the proposal is escaped. `change` is the
 * service's change line, with actions by their labels (#812); else the plain one.
 */
export function proposalText(
  p: ProposalRow,
  now: Date,
  change = changeLine(p.kind, JSON.parse(p.payload) as unknown),
): string {
  return [
    `<b>${esc(p.title)}</b>`,
    `Why: ${esc(p.why)}`,
    `Change: ${esc(change)}`,
    `<i>${expiresLine(p.expires, now)}</i>`,
  ].join('\n')
}

/** The word a decided proposal's message ends as; an approval with a note says it, as the hub does. */
export function stateWord(p: Pick<ProposalRow, 'state' | 'reason'>): string {
  switch (p.state) {
    case 'approved':
      return p.reason === null ? '✅ Approved' : `✅ Approved: ${esc(p.reason)}`
    case 'rejected':
      return 'Declined'
    case 'expired':
      return 'Expired'
    case 'superseded':
      return 'Replaced by a revised one'
    case 'failed':
      return `Failed: ${esc(p.reason ?? 'unknown')}`
    case 'pending':
      return 'Waiting'
  }
}

/** A decided proposal's message: its title and the word. */
const decidedText = (p: ProposalRow): string => `<b>${esc(p.title)}</b>\n${stateWord(p)}`

/** The same for one whose class the owner keeps off Telegram (#112): the word alone, no note. */
const neutralDecided = (p: ProposalRow): string =>
  `${esc(NEUTRAL_PROPOSAL)}\n${p.state === 'failed' ? 'Failed' : stateWord({ state: p.state, reason: null })}`

export class ProposalTelegram {
  readonly #proposals: ProposalService
  readonly #client: TelegramClient
  readonly #owner: () => Promise<number | null>
  readonly #log: Logger
  readonly #now: () => Date
  #confirms: ConfirmService | null = null
  readonly #portalName: (id: string) => string
  readonly #consent: Pick<Consent, 'forProposal'> | undefined
  /**
   * The chat an Edit press waits on, and until when (epoch ms); `portal` when it waits for the
   * answer to Make it easier (#513).
   */
  #edit: { chat: number; proposal: number; until: number; portal?: string } | null = null

  constructor(deps: {
    proposals: ProposalService
    client: TelegramClient
    /** The owner's chat, or null while none is known. */
    owner: () => Promise<number | null>
    log: Logger
    now?: () => Date
    /** A portal's name from its id; the id itself when not given. */
    portalName?: (id: string) => string
    /**
     * The owner's consent by class (#112): a proposal whose class the owner keeps off Telegram
     * goes there as one neutral line with no button. Without it every proposal goes as written.
     */
    consent?: Pick<Consent, 'forProposal'>
  }) {
    this.#portalName = deps.portalName ?? ((id) => id)
    this.#consent = deps.consent
    this.#proposals = deps.proposals
    this.#client = deps.client
    this.#owner = deps.owner
    this.#log = deps.log.child({ component: 'proposals-telegram' })
    this.#now = deps.now ?? (() => new Date())
  }

  /** Registers the buttons with core's questions and listens for new and decided proposals. */
  attach(confirms: ConfirmService): void {
    this.#confirms = confirms
    confirms.on(
      PROPOSAL_KIND,
      async (payload, button, { chat }) =>
        await this.#press(Payload.parse(payload).proposal, button, chat),
      PROPOSAL_BUTTONS,
      { ttlMs: PROPOSAL_TTL_MS },
    )
    // Each kind with its own buttons is its own question kind, with those buttons (#513).
    for (const kind of PROPOSAL_KINDS) {
      const own = this.#proposals.buttonsOf(kind)
      if (own === null) continue
      confirms.on(
        ownKind(kind),
        async (payload, button, { chat }) =>
          await this.#pressOwn(kind, Payload.parse(payload).proposal, button, chat),
        own.map((b) => ({ id: b.id, text: b.text })),
        { ttlMs: PROPOSAL_TTL_MS },
      )
    }
    this.#proposals.on('created', (p) => this.#announce(p))
    this.#proposals.on('expired', (p) => this.#settleMessage(p))
    this.#proposals.on('decided', (p, choice) => this.#decided(p, choice))
  }

  /** One message per pending proposal, the soonest to expire first, for /proposals. */
  async list(): Promise<Reply[]> {
    const pending = await this.#proposals.pending()
    if (pending.length === 0) return [{ text: EMPTY_LINE }]
    const out: Reply[] = []
    for (const p of pending) out.push(await this.#reply(p))
    return out
  }

  /**
   * The attachment for the owner's message after an Edit press, within 10 minutes and in the
   * same chat; null otherwise. Any next message ends the window.
   */
  async takeEdit(chat: number): Promise<string | null> {
    const edit = this.#edit
    if (edit === null) return null
    this.#edit = null
    if (edit.chat !== chat || this.#now().getTime() > edit.until) return null
    if (edit.portal !== undefined) {
      // The portal's id and nothing else of the proposal (#513).
      this.#log.info({ id: edit.proposal }, 'an answer to make it easier goes to Silas')
      return [
        `The owner was asked what would make the portal "${edit.portal}" easier to keep using; this message is their answer.`,
        'Help with that. Any change goes through a proposal for their OK.',
      ].join('\n')
    }
    const p = await this.#proposals.get(edit.proposal)
    if (p?.state !== 'pending') return null
    this.#log.info({ id: p.id, kind: p.kind }, 'an edit goes to Silas')
    // A light's rule (#671) is filed only through the checked tool, never assistant.propose.
    const resend =
      p.kind === 'nudge' && p.from === 'silas'
        ? `The owner pressed Edit on it. File the rule they ask for instead with ${toolName(LIGHT_RULE_ACTION)}, and tell them to decline this one.`
        : `The owner pressed Edit on it. Make the change they ask for and send it with ${toolName(PROPOSE_ACTION)}, kind "${p.kind}" and replaces ${String(p.id)}.`
    return [
      `Proposal #${String(p.id)} (${p.kind}): ${p.title}`,
      `Why: ${p.why}`,
      `Change: ${this.#proposals.changeLine(p)}`,
      `Payload: ${p.payload}`,
      resend,
    ].join('\n')
  }

  /**
   * Whether the owner keeps a class of this proposal off Telegram (#112). Logs its id, kind and
   * the class, never its title, why or payload.
   */
  #keptOff(p: ProposalRow): boolean {
    const refusal = this.#consent?.forProposal(p, ['telegram']) ?? null
    if (refusal === null) return false
    this.#log.info(
      { id: p.id, kind: p.kind, class: refusal.class, destination: refusal.to },
      'a proposal went as a neutral line: the owner keeps its class off Telegram',
    )
    return true
  }

  /** The message for a proposal, for /proposals and a new one: neutral when kept off (#112). */
  async #reply(p: ProposalRow): Promise<Reply> {
    if (this.#keptOff(p)) return { text: esc(NEUTRAL_PROPOSAL) }
    const text = proposalText(p, this.#now(), this.#proposals.changeLine(p))
    if (this.#confirms === null) return { text }
    // A day past the proposal's own expiry, so a late press reaches the inbox and says "Expired".
    const ttlMs = Math.max(0, Date.parse(p.expires) - this.#now().getTime()) + DAY_MS
    const own = this.#proposals.buttonsOf(p.kind) !== null
    const buttons = await this.#confirms.ask(
      own ? ownKind(p.kind) : PROPOSAL_KIND,
      { proposal: p.id },
      { reuse: true, ttlMs },
    )
    return { text, buttons }
  }

  /** A new proposal: its message to the owner's chat, whose id is kept so it can be edited. */
  async #announce(p: ProposalRow): Promise<void> {
    const chat = await this.#owner()
    if (chat === null) {
      this.#log.info({ id: p.id }, 'no owner chat yet; the proposal waits in the hub')
      return
    }
    try {
      const message = await sendReply(this.#client, chat, await this.#reply(p))
      await this.#proposals.store.setMessage(p.id, chat, message)
    } catch (err) {
      this.#log.warn({ id: p.id, ...errFields(err) }, 'a proposal could not be sent')
    }
  }

  /**
   * A decided proposal. After Make it easier (#513) the window opens in the proposal's chat, or
   * the owner's when it has no message, and the question goes there; else the word.
   */
  async #decided(p: ProposalRow, choice?: string): Promise<void> {
    if (p.kind !== 'checkin' || choice !== EASIER || p.portal === null) {
      await this.#settleMessage(p)
      return
    }
    const chat = p.chat ?? (await this.#owner())
    if (chat === null) return
    this.#edit = {
      chat,
      proposal: p.id,
      until: this.#now().getTime() + EDIT_WINDOW_MS,
      portal: p.portal,
    }
    this.#log.info({ id: p.id, kind: p.kind }, 'the owner chose make it easier')
    const text = this.#easierText(p)
    if (p.message !== null) {
      await this.#settleMessage(p, text)
      return
    }
    try {
      await this.#client.sendMessage({ chat_id: chat, text, parse_mode: 'HTML' })
    } catch (err) {
      this.#log.warn({ id: p.id, ...errFields(err) }, 'a proposal message could not be sent')
    }
  }

  #easierText(p: ProposalRow): string {
    return `${this.#decidedText(p)}\n${esc(easierQuestion(this.#portalName(p.portal ?? '')))}`
  }

  /** A decided proposal's message, without its title once its class is kept off Telegram. */
  #decidedText(p: ProposalRow): string {
    return this.#keptOff(p) ? neutralDecided(p) : decidedText(p)
  }

  /** A decided or expired proposal: its message becomes the word, and its buttons go. */
  async #settleMessage(p: ProposalRow, given?: string): Promise<void> {
    if (p.chat === null || p.message === null) return
    const text = given ?? this.#decidedText(p)
    try {
      await this.#client.editMessage(
        { chat_id: p.chat, message_id: p.message, text, parse_mode: 'HTML' },
        false,
      )
    } catch (err) {
      this.#log.warn({ id: p.id, ...errFields(err) }, 'a proposal message could not be edited')
    }
  }

  /**
   * A press of a kind's own button (#513): one that approves approves with it as the choice, one
   * that declines declines. The proposal must be of that kind; anything else decides nothing.
   */
  async #pressOwn(kind: string, id: number, button: string, chat: number): Promise<string> {
    const b = this.#proposals.buttonsOf(kind)?.find((x) => x.id === button)
    try {
      const p = await this.#proposals.get(id)
      if (p === undefined) return 'That proposal is gone.'
      if (b === undefined || p.kind !== kind) return decidedText(p)
      if (b.settles === 'rejected') return decidedText(await this.#proposals.reject(id, 'telegram'))
      const after = await this.#proposals.approve(id, 'telegram', b.id)
      // The window opened in the decided listener, in the proposal's own chat.
      return after.state === 'approved' && b.id === EASIER && after.chat === chat
        ? this.#easierText(after)
        : decidedText(after)
    } catch (err) {
      if (!(err instanceof ProposalError)) throw err
      const p = await this.#proposals.get(id)
      return p === undefined ? 'That proposal is gone.' : decidedText(p)
    }
  }

  /** A press of Approve, Edit or Decline. Answers what the pressed message becomes. */
  async #press(id: number, button: string, chat: number): Promise<string> {
    try {
      if (button === 'approve') return decidedText(await this.#proposals.approve(id, 'telegram'))
      if (button === 'decline') return decidedText(await this.#proposals.reject(id, 'telegram'))
      const p = await this.#proposals.get(id)
      if (p === undefined) return 'That proposal is gone.'
      if (p.state !== 'pending' || p.expires <= this.#now().toISOString()) {
        return decidedText(p.state === 'pending' ? { ...p, state: 'expired' } : p)
      }
      this.#edit = { chat, proposal: id, until: this.#now().getTime() + EDIT_WINDOW_MS }
      this.#log.info({ id, kind: p.kind }, 'the owner pressed Edit')
      return `${proposalText(p, this.#now(), this.#proposals.changeLine(p))}\n${EDIT_QUESTION}`
    } catch (err) {
      if (!(err instanceof ProposalError)) throw err
      // A stale button tells the truth: the state it is in now.
      const p = await this.#proposals.get(id)
      return p === undefined ? 'That proposal is gone.' : decidedText(p)
    }
  }
}
