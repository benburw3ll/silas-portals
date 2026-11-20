// The hub's Silas page (ADR-0011; the Assistant tab until #613), v0.1's Bot tab moved to core: the owner's rules, what the
// assistant may do, its limits and model, Telegram's state, the exact prompt Claude gets, and a
// "Try it" box. Edits are a draft until saved; the prompt shown is always the saved one.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AI_EFFORTS, AI_MODELS } from '@silas/sdk'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Button, Card, Toggle } from '@silas/ui'
import { useEffect, useState, type SyntheticEvent } from 'react'
import { z } from 'zod'
import {
  AlertDelivery,
  AlertsView,
  AlertView,
  AskOutput,
  ConfirmPressed,
  AssistantView,
  COACH_TONES,
  coreKey,
  DailyView,
  QUIET_MODES,
  TelegramPair,
  TelegramView,
  useCoreGet,
  type AssistantSettings,
  type CoachTone,
  type QuietMode,
} from './api.ts'
import styles from './Hub.module.css'
import { NudgesCard } from './NudgesCard.tsx'
import { QuietCheckCard } from './QuietCheckCard.tsx'

const VIEW = '/v1/assistant'

const SOURCE: Record<AssistantSettings['rules'][number]['from'], string> = {
  default: 'built in',
  hub: 'added here',
  chat: 'taught in a chat',
  silas: "Silas's, approved",
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export function SilasPage() {
  const client = useCore()
  const queryClient = useQueryClient()
  // Rules taught over Telegram show up when the window comes back, as in v0.1's Bot tab.
  const view = useQuery<AssistantView, CoreError>({
    queryKey: coreKey(VIEW),
    queryFn: ({ signal }) => client.request('GET', VIEW, AssistantView, { signal }),
    refetchOnWindowFocus: true,
  })
  // The edits in progress; null while there are none, so the saved settings show, and a refetch
  // never overwrites edits.
  const [edits, setDraft] = useState<AssistantSettings | null>(null)
  const saved = view.data?.settings
  const draft = edits ?? saved
  const dirty = edits !== null && saved !== undefined && !same(edits, saved)

  const save = useMutation<AssistantView, CoreError, AssistantSettings>({
    // A rule added here has no id or date until core gives it one.
    mutationFn: (settings) =>
      client.request('PATCH', VIEW, AssistantView, {
        body: {
          ...settings,
          rules: settings.rules.map(({ id, added, ...rule }) => ({
            ...rule,
            ...(id === '' ? {} : { id }),
            ...(added === '' ? {} : { added }),
          })),
        },
      }),
    onSuccess: (next) => {
      queryClient.setQueryData(coreKey(VIEW), next)
      setDraft(null)
    },
  })

  return (
    <>
      <h1>Silas</h1>
      <p className={styles.lead}>
        What Silas follows and may do, in Telegram and in “Try it” below.
      </p>
      {view.error !== null && <p className={styles.error}>{view.error.message}</p>}
      {view.data !== undefined && draft !== undefined && (
        <div className={styles.cards}>
          <NameCard draft={draft} setDraft={setDraft} />
          <RulesCard draft={draft} setDraft={setDraft} coreRules={view.data.coreRules} />
          <LimitsCard draft={draft} setDraft={setDraft} />
          <TelegramCard />
          <AlertsCard />
          <NudgesCard />
          <QuietCheckCard />
          <DaysCard />
          <PromptCard view={view.data} dirty={dirty} />
          <TryCard />
        </div>
      )}
      {dirty && (
        <div className={styles.savebar} role="region" aria-label="Unsaved changes">
          <span>Unsaved changes</span>
          <Button
            variant="primary"
            disabled={save.isPending}
            onClick={() => {
              save.mutate(edits)
            }}
          >
            Save
          </Button>
          <Button
            onClick={() => {
              setDraft(null)
            }}
          >
            Discard
          </Button>
          {save.error !== null && (
            <span className={styles.error} role="alert">
              Not saved: {save.error.message}
            </span>
          )}
        </div>
      )}
    </>
  )
}

interface DraftProps {
  draft: AssistantSettings
  setDraft: (next: AssistantSettings) => void
}

/** What each of the coach's tones (#144) sounds like; core holds each as one fixed sentence. */
const TONE_TEXT: Record<CoachTone, string> = {
  gentle: 'Gentle: warm and patient',
  steady: 'Steady: calm and matter-of-fact',
  direct: 'Direct: plain and to the point',
}

/**
 * What the assistant is called, its tone and how it sounds (ADR-0018, #144); one line each, as
 * core keeps them.
 */
function NameCard({ draft, setDraft }: DraftProps) {
  return (
    <Card title="Name, tone and voice" accent="gold">
      {/* One per line, a step apart: a tone's whole sentence fits (#907). */}
      <div className={styles.stack}>
        <label className={styles.field}>
          Name
          <input
            maxLength={64}
            value={draft.name}
            onChange={(e) => {
              setDraft({ ...draft, name: e.currentTarget.value })
            }}
          />
        </label>
        <label className={styles.field}>
          Tone
          <select
            value={draft.coach.tone}
            onChange={(e) => {
              const value = e.currentTarget.value
              const tone = COACH_TONES.find((t) => t === value) ?? draft.coach.tone
              setDraft({ ...draft, coach: { ...draft.coach, tone } })
            }}
          >
            {COACH_TONES.map((tone) => (
              <option key={tone} value={tone}>
                {TONE_TEXT[tone]}
              </option>
            ))}
          </select>
        </label>
        <label className={styles.field}>
          Voice (optional): how it sounds, in your words
          <textarea
            rows={2}
            maxLength={500}
            placeholder="Warm and brief, with a dry sense of humour."
            value={draft.voice}
            onChange={(e) => {
              setDraft({ ...draft, voice: e.currentTarget.value.replace(/\s*\n\s*/g, ' ') })
            }}
          />
        </label>
      </div>
      <p className={styles.muted}>
        The name opens its prompt and its Telegram replies. To show a new name in Telegram’s bot
        profile too, run <code>cli telegram profile</code> once it’s saved. Every tone keeps the
        built-in rules: brief, encouraging, and never shaming.
      </p>
    </Card>
  )
}

function RulesCard({ draft, setDraft, coreRules }: DraftProps & { coreRules: string[] }) {
  const [text, setText] = useState('')
  const rules = draft.rules
  const setRule = (i: number, patch: Partial<(typeof rules)[number]>) => {
    setDraft({ ...draft, rules: rules.map((r, j) => (j === i ? { ...r, ...patch } : r)) })
  }
  const add = (e: SyntheticEvent) => {
    e.preventDefault()
    const t = text.trim()
    if (t === '') return
    // Core gives a new rule its id and date when it's saved.
    setDraft({ ...draft, rules: [...rules, { id: '', text: t, on: true, from: 'hub', added: '' }] })
    setText('')
  }
  return (
    <>
      <Card title="Your rules" accent="gold">
        <p className={styles.muted}>
          Standing instructions it follows on every message. In a chat, say “from now on …” to teach
          it a new one; it shows up here.
        </p>
        <ul className={styles.rules}>
          {rules.map((r, i) => (
            <li key={`${r.id}-${String(i)}`} className={styles.rule}>
              <Toggle
                checked={r.on}
                label={`Rule ${String(i + 1)} on`}
                onChange={(on) => {
                  setRule(i, { on })
                }}
              />
              {/* A textarea that grows with its rule, so a long rule is read whole (#898). */}
              <textarea
                aria-label={`Rule ${String(i + 1)}`}
                rows={1}
                value={r.text}
                maxLength={300}
                className={r.on ? undefined : styles.off}
                onChange={(e) => {
                  setRule(i, { text: e.currentTarget.value.replace(/[\r\n]+/g, ' ') })
                }}
                // One line of text that wraps: Enter adds nothing, as in the old field.
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.preventDefault()
                }}
              />
              <span className={styles.badge}>{SOURCE[r.from]}</span>
              <Button
                aria-label={`Delete rule ${String(i + 1)}`}
                onClick={() => {
                  setDraft({ ...draft, rules: rules.filter((_, j) => j !== i) })
                }}
              >
                Delete
              </Button>
            </li>
          ))}
        </ul>
        <form className={styles.actions} onSubmit={add}>
          <input
            aria-label="New rule"
            className={styles.grow}
            value={text}
            maxLength={300}
            placeholder="Add a rule, such as: Keep answers to one sentence unless I ask for more"
            onChange={(e) => {
              setText(e.currentTarget.value)
            }}
          />
          <Button type="submit">Add</Button>
        </form>
      </Card>
      <Card title="Always follows" accent="info">
        <p className={styles.muted}>Built in, so it stays reliable. These can’t be switched off.</p>
        {/* Folded: a long list the owner reads once, not every visit. */}
        <details>
          <summary>Show the {coreRules.length} built-in rules</summary>
          <ul className={styles.plain}>
            {coreRules.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </details>
      </Card>
    </>
  )
}

function LimitsCard({ draft, setDraft }: DraftProps) {
  const num = (v: string) => Number.parseInt(v, 10) || 0
  return (
    <Card title="Limits and model" accent="warn">
      <div className={styles.row}>
        <label className={styles.field}>
          Questions a day
          <input
            type="number"
            min={1}
            max={500}
            value={draft.limits.asksPerDay}
            onChange={(e) => {
              setDraft({
                ...draft,
                limits: { ...draft.limits, asksPerDay: num(e.currentTarget.value) },
              })
            }}
          />
        </label>
        <label className={styles.field}>
          Turns of chat it remembers
          <input
            type="number"
            min={0}
            max={20}
            value={draft.limits.memoryTurns}
            onChange={(e) => {
              setDraft({
                ...draft,
                limits: { ...draft.limits, memoryTurns: num(e.currentTarget.value) },
              })
            }}
          />
        </label>
      </div>
      <div className={styles.row}>
        <label className={styles.field}>
          Chat model
          <select
            value={draft.model.chat}
            onChange={(e) => {
              setDraft({ ...draft, model: { ...draft.model, chat: e.currentTarget.value } })
            }}
          >
            {AI_MODELS.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </label>
        <label className={styles.field}>
          Larger model
          <select
            value={draft.model.escalation}
            onChange={(e) => {
              setDraft({ ...draft, model: { ...draft.model, escalation: e.currentTarget.value } })
            }}
          >
            {AI_MODELS.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </label>
        <label className={styles.field}>
          Effort
          <select
            value={draft.model.effort}
            onChange={(e) => {
              setDraft({ ...draft, model: { ...draft.model, effort: e.currentTarget.value } })
            }}
          >
            {AI_EFFORTS.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </label>
        <label className={styles.field}>
          Most tokens per reply
          <input
            type="number"
            min={1024}
            max={16000}
            step={512}
            value={draft.model.maxTokens}
            onChange={(e) => {
              setDraft({
                ...draft,
                model: { ...draft.model, maxTokens: num(e.currentTarget.value) },
              })
            }}
          />
        </label>
      </div>
      <EscalationFields draft={draft} setDraft={setDraft} />
      <label className={styles.line}>
        <Toggle
          checked={draft.aboutMe}
          label="Send my “About me” with every message"
          onChange={(aboutMe) => {
            setDraft({ ...draft, aboutMe })
          }}
        />
        Send my “About me” (Settings) with every message
      </label>
      <p className={styles.muted}>
        Every message counts against the AI caps, like any AI call: up to $0.50 a day for{' '}
        {draft.name.trim() === '' ? 'the assistant' : draft.name}.
      </p>
    </Card>
  )
}

/** The long-message length core accepts (settings.ts). */
const LONG = { min: 50, max: 4000 } as const

/** Analysis words from the comma-separated field, as the strict PATCH takes them. */
const parseWords = (text: string): string[] =>
  text
    .split(',')
    .map((w) => w.trim().slice(0, 40))
    .filter((w) => w !== '')
    .slice(0, 30)

/** When a message runs on the larger model instead of the chat model (#139). */
function EscalationFields({ draft, setDraft }: DraftProps) {
  const esc = draft.escalation
  // The words as typed, while they still say what the draft holds; after a reset or a save the
  // field follows the draft again.
  const [typed, setTyped] = useState(esc.words.join(', '))
  const words = parseWords(typed).join('\n') === esc.words.join('\n') ? typed : esc.words.join(', ')
  // The length as typed while it is being edited: the draft only takes a value in range.
  const [long, setLong] = useState<string | null>(null)
  const set = (patch: Partial<AssistantSettings['escalation']>) => {
    setDraft({ ...draft, escalation: { ...esc, ...patch } })
  }
  return (
    <>
      <label className={styles.line}>
        <Toggle
          checked={esc.on}
          label="Use the larger model when a message needs it"
          onChange={(on) => {
            set({ on })
          }}
        />
        Use the larger model when a message asks for analysis, is long, or follows one that did
      </label>
      <div className={styles.row}>
        <label className={`${styles.field} ${styles.grow}`}>
          Analysis words
          <input
            value={words}
            disabled={!esc.on}
            onChange={(e) => {
              const text = e.currentTarget.value
              setTyped(text)
              set({ words: parseWords(text) })
            }}
          />
        </label>
        <label className={styles.field}>
          Long message (characters)
          <input
            type="number"
            min={LONG.min}
            max={LONG.max}
            step={50}
            disabled={!esc.on}
            value={long ?? esc.longChars}
            onChange={(e) => {
              const text = e.currentTarget.value
              setLong(text)
              const n = Number.parseInt(text, 10)
              if (n >= LONG.min && n <= LONG.max) set({ longChars: n })
            }}
            onBlur={() => {
              setLong(null)
            }}
          />
        </label>
      </div>
      <label className={styles.line}>
        <Toggle
          checked={esc.sticky}
          label="Keep a follow-up on the larger model"
          onChange={(sticky) => {
            set({ sticky })
          }}
        />
        Keep a follow-up within 10 minutes on the larger model
      </label>
      <p className={styles.muted}>
        /think in Telegram always asks with the larger model. A plain message that the chat model
        cuts short or can’t finish runs once more on the larger model, unless something was already
        changed.
      </p>
    </>
  )
}

const STATE_TEXT: Record<string, string> = {
  off: 'Off',
  starting: 'Starting',
  polling: 'Polling',
  'no-token': 'No bot token',
  unauthorized: 'Bot token refused',
  conflict: 'Conflict',
  'rate-limited': 'Slowed down by Telegram',
  error: 'Retrying after an error',
  stopped: 'Stopped',
}

function TelegramCard() {
  const client = useCore()
  const queryClient = useQueryClient()
  const telegram = useCoreGet('/v1/telegram', TelegramView)
  const t = telegram.data
  const refresh = () => queryClient.invalidateQueries({ queryKey: coreKey('/v1/telegram') })
  const [now, setNow] = useState(() => Date.now())
  // The one-time code a private /start needs (#297): shown here and nowhere else.
  const pair = useMutation<TelegramPair, CoreError>({
    mutationFn: () => client.request('POST', '/v1/telegram/pair', TelegramPair),
    onSuccess: () => {
      setNow(Date.now())
      void refresh()
    },
    // 409: a chat was set meanwhile, so the card shows it.
    onError: (err) => {
      if (err.status === 409) void refresh()
    },
  })
  const code = t?.chatSet === false ? pair.data : undefined
  // While a code shows, the minutes count down and the card looks again, so a captured chat
  // replaces the spent code within 15 seconds.
  useEffect(() => {
    if (code === undefined) return
    const timer = setInterval(() => {
      setNow(Date.now())
      void queryClient.invalidateQueries({ queryKey: coreKey('/v1/telegram') })
    }, 15_000)
    return () => {
      clearInterval(timer)
    }
  }, [code, queryClient])
  const minutesLeft =
    code === undefined ? 0 : Math.ceil((new Date(code.expires).getTime() - now) / 60_000)
  return (
    <Card title="Telegram" accent="info">
      {telegram.error !== null && <p className={styles.error}>{telegram.error.message}</p>}
      {t !== undefined && (
        <ul className={styles.list}>
          <li>
            <span>State</span>
            <span>{t.mode === 'on' ? (STATE_TEXT[t.state] ?? t.state) : 'Off'}</span>
          </li>
          {t.reason !== null && (
            <li>
              <span>Why</span>
              <span>{t.reason}</span>
            </li>
          )}
          <li>
            <span>Bot</span>
            <span>
              {t.bot.key === 'live' ? 'the real bot' : 'the dev bot'}
              {t.bot.client === 'fake' ? ' (fake: nothing reaches Telegram)' : ''}
            </span>
          </li>
          <li>
            <span>Chat</span>
            <span>{t.chatSet ? 'set' : 'none yet'}</span>
          </li>
          {code !== undefined && (
            <li>
              <span>Pairing code</span>
              <span>
                <span className={styles.pairCode}>{code.code}</span>{' '}
                {minutesLeft > 0
                  ? `expires in ${String(minutesLeft)} minute${minutesLeft === 1 ? '' : 's'}`
                  : 'expired: make a new one'}
              </span>
            </li>
          )}
          {t.lastUpdateAt !== null && (
            <li>
              <span>Last message</span>
              <span>{new Date(t.lastUpdateAt).toLocaleString()}</span>
            </li>
          )}
        </ul>
      )}
      {t?.chatSet === false && (
        <p>
          <Button
            disabled={pair.isPending}
            onClick={() => {
              pair.mutate()
            }}
          >
            Pair a chat
          </Button>{' '}
          <span className={styles.muted}>
            Then send <code>/start &lt;code&gt;</code> to the bot in a private chat.
          </span>
        </p>
      )}
      {pair.error !== null && pair.error.status !== 409 && (
        <p className={styles.error}>{pair.error.message}</p>
      )}
      <p className={styles.muted}>
        Switched with <code>cli telegram enable</code> and <code>disable</code>.
      </p>
    </Card>
  )
}

const ALERTS = '/v1/alerts'

/** What an alert does in quiet hours, in the owner's words. */
const QUIET_TEXT: Record<QuietMode, string> = {
  send: 'Send it anyway',
  hold: 'Wait until they end',
  drop: 'Drop it',
}

/**
 * Alerts (ADR-0015): quiet hours and the hourly limit for all of them (#209), then each one's
 * switch, options and what it does in quiet hours. A change saves at once, apart from the
 * page's draft, as `cli alerts` does.
 */
function AlertsCard() {
  const client = useCore()
  const queryClient = useQueryClient()
  const alerts = useCoreGet(ALERTS, AlertsView)
  const refresh = () => queryClient.invalidateQueries({ queryKey: coreKey(ALERTS) })
  const save = useMutation<AlertView, CoreError, { name: string; body: object }>({
    mutationFn: ({ name, body }) =>
      client.request('PATCH', `${ALERTS}/${encodeURIComponent(name)}`, AlertView, { body }),
    onSuccess: refresh,
  })
  const saveDelivery = useMutation<AlertDelivery, CoreError, object>({
    mutationFn: (body) => client.request('PATCH', ALERTS, AlertDelivery, { body }),
    onSuccess: refresh,
  })
  const pending = save.isPending || saveDelivery.isPending
  const failed = save.error ?? saveDelivery.error
  const data = alerts.data
  return (
    <Card title="Alerts" accent="warn">
      {alerts.error !== null && <p className={styles.error}>{alerts.error.message}</p>}
      {data !== undefined && (
        <DeliveryFields
          delivery={data.delivery}
          disabled={pending}
          onSave={(body) => {
            saveDelivery.mutate(body)
          }}
        />
      )}
      {data?.alerts.length === 0 && (
        <p className={styles.muted}>No portal sends alerts from here yet.</p>
      )}
      {data?.alerts.map((a) => (
        <div key={a.name} className={styles.group}>
          <label className={styles.line} title={a.description}>
            <Toggle
              checked={a.on}
              label={a.title}
              disabled={save.isPending}
              onChange={(on) => {
                save.mutate({ name: a.name, body: { on } })
              }}
            />
            {a.title}
          </label>
          <p className={styles.muted}>{a.description}</p>
          <div className={styles.row}>
            {Object.entries(a.schema.properties ?? {}).map(([field, prop]) => {
              const value = a.options[field]
              return prop.type === 'boolean' ? (
                <label key={field} className={styles.line}>
                  <Toggle
                    checked={value === true}
                    label={prop.description ?? field}
                    disabled={save.isPending}
                    onChange={(v) => {
                      save.mutate({ name: a.name, body: { options: { [field]: v } } })
                    }}
                  />
                  {prop.description ?? field}
                </label>
              ) : (
                <AlertNumber
                  key={`${field}:${String(value)}`}
                  label={prop.description ?? field}
                  value={typeof value === 'number' ? value : 0}
                  min={prop.minimum}
                  max={prop.maximum}
                  step={prop.type === 'integer' ? 1 : 'any'}
                  onSave={(v) => {
                    save.mutate({ name: a.name, body: { options: { [field]: v } } })
                  }}
                />
              )
            })}
            <label className={styles.field}>
              In quiet hours
              <select
                value={a.quiet}
                disabled={pending}
                onChange={(e) => {
                  const value = e.currentTarget.value
                  const quiet = QUIET_MODES.find((q) => q === value)
                  if (quiet !== undefined) save.mutate({ name: a.name, body: { quiet } })
                }}
              >
                {QUIET_MODES.map((q) => (
                  <option key={q} value={q}>
                    {QUIET_TEXT[q]}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
      ))}
      {failed !== null && (
        <p className={styles.error} role="alert">
          Not saved: {failed.message}
        </p>
      )}
      {data !== undefined && (!data.telegram.on || !data.telegram.chatSet) && (
        <p className={styles.muted}>
          {data.telegram.on
            ? 'No Telegram chat is paired yet, so no alert can be sent.'
            : 'The Telegram bot is off, so no alert can be sent yet.'}
        </p>
      )}
    </Card>
  )
}

/** The weekday of a day key, short: "Tue". */
const weekday = (day: string) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  })

/**
 * The daily summary (#108): the last 7 days, today's so far, each a line from every portal that
 * had one. Silas reads the same lines for the portals a message touches.
 */
function DaysCard() {
  const daily = useCoreGet('/v1/daily', DailyView, { refetchMs: 5 * 60_000 })
  return (
    <Card title="Days" accent="info">
      <p className={styles.muted}>
        A line a day from each portal, stored after midnight. Silas reads them for the portals a
        message is about; <code>/day</code> in Telegram shows one day.
      </p>
      {daily.error !== null && <p className={styles.error}>{daily.error.message}</p>}
      {daily.data?.days.map((d) => (
        <div key={d.day} className={styles.group} role="group" aria-label={d.day}>
          <div className={styles.groupHead}>
            <b>{d.live ? 'Today' : weekday(d.day)}</b>
            {d.live && <span className={styles.muted}>so far</span>}
          </div>
          {d.lines.length > 0 ? (
            <ul className={styles.list}>
              {d.lines.map((l) => (
                <li key={l.id}>
                  <span>{l.name}</span>
                  <span>{l.line}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.muted}>
              {d.live || d.builtAt !== null ? 'No portal had a line.' : 'Not built.'}
            </p>
          )}
        </div>
      ))}
      {daily.data?.days.some((d) => !d.live && d.builtAt === null) === true && (
        <p className={styles.muted}>
          Days before the summary started aren’t built. <code>cli daily backfill</code> builds them
          from the portals’ own data.
        </p>
      )}
    </Card>
  )
}

/** The quiet hours a switch turns on, until the owner sets their own. */
const NIGHT = { start: '22:00', end: '07:00' } as const

/**
 * Quiet hours and the hourly limit, for every alert (#209). Each change sends only what
 * PATCH /v1/alerts takes: `quietHours` ({ start, end } or null) or `perHour` (a number or null).
 */
function DeliveryFields(props: {
  delivery: AlertDelivery
  disabled: boolean
  onSave: (body: object) => void
}) {
  const { quietHours, perHour } = props.delivery
  return (
    <div className={styles.group}>
      <label className={styles.line}>
        <Toggle
          checked={quietHours !== null}
          label="Quiet hours"
          disabled={props.disabled}
          onChange={(on) => {
            props.onSave({ quietHours: on ? NIGHT : null })
          }}
        />
        Quiet hours
      </label>
      <p className={styles.muted}>
        In quiet hours each alert goes anyway, waits until they end or is dropped, as set below.
        Past the hourly limit, the rest go in one summary, apart from those set to send anyway.
      </p>
      <div className={styles.row}>
        {quietHours !== null && (
          <QuietHoursFields
            key={`${quietHours.start}-${quietHours.end}`}
            value={quietHours}
            disabled={props.disabled}
            onSave={(q) => {
              props.onSave({ quietHours: q })
            }}
          />
        )}
        <PerHourField
          key={String(perHour)}
          value={perHour}
          disabled={props.disabled}
          onSave={(n) => {
            props.onSave({ perHour: n })
          }}
        />
      </div>
    </div>
  )
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/

/** Quiet hours' start and end, saved when either field loses focus with a new, whole time. */
function QuietHoursFields(props: {
  value: { start: string; end: string }
  disabled: boolean
  onSave: (value: { start: string; end: string }) => void
}) {
  const [start, setStart] = useState(props.value.start)
  const [end, setEnd] = useState(props.value.end)
  const commit = () => {
    if (!HHMM.test(start) || !HHMM.test(end)) {
      setStart(props.value.start)
      setEnd(props.value.end)
    } else if (start !== props.value.start || end !== props.value.end) {
      props.onSave({ start, end })
    }
  }
  return (
    <>
      <label className={styles.field}>
        From
        <input
          type="time"
          value={start}
          disabled={props.disabled}
          onChange={(e) => {
            setStart(e.currentTarget.value)
          }}
          onBlur={commit}
        />
      </label>
      <label className={styles.field}>
        To
        <input
          type="time"
          value={end}
          disabled={props.disabled}
          onChange={(e) => {
            setEnd(e.currentTarget.value)
          }}
          onBlur={commit}
        />
      </label>
    </>
  )
}

/** The most alerts an hour, 1 to 60, or blank for no limit; saved like AlertNumber. */
function PerHourField(props: {
  value: number | null
  disabled: boolean
  onSave: (value: number | null) => void
}) {
  const shown = props.value === null ? '' : String(props.value)
  const [text, setText] = useState(shown)
  const commit = () => {
    const n = Number(text)
    if (text.trim() === '') {
      if (props.value !== null) props.onSave(null)
    } else if (Number.isInteger(n) && n >= 1 && n <= 60 && n !== props.value) {
      props.onSave(n)
    } else {
      setText(shown)
    }
  }
  return (
    <label className={styles.field}>
      Most alerts an hour
      <input
        type="number"
        min={1}
        max={60}
        step={1}
        placeholder="No limit"
        value={text}
        disabled={props.disabled}
        onChange={(e) => {
          setText(e.currentTarget.value)
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit()
        }}
      />
    </label>
  )
}

/** A number option, saved when the field loses focus or Enter is pressed. */
function AlertNumber(props: {
  label: string
  value: number
  min: number | undefined
  max: number | undefined
  step: number | 'any'
  onSave: (value: number) => void
}) {
  const [text, setText] = useState(String(props.value))
  const commit = () => {
    const n = Number(text)
    if (text.trim() !== '' && Number.isFinite(n) && n !== props.value) props.onSave(n)
    else setText(String(props.value))
  }
  return (
    <label className={styles.field}>
      {props.label}
      <input
        type="number"
        value={text}
        {...(props.min === undefined ? {} : { min: props.min })}
        {...(props.max === undefined ? {} : { max: props.max })}
        step={props.step}
        onChange={(e) => {
          setText(e.currentTarget.value)
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit()
        }}
      />
    </label>
  )
}

function PromptCard({ view, dirty }: { view: AssistantView; dirty: boolean }) {
  return (
    <Card title="Exact prompt" accent="blue">
      <p className={styles.muted}>
        {dirty
          ? 'This is the saved version. Save to see your changes here.'
          : 'Exactly what the assistant is told before every message, built from the settings above.'}
      </p>
      <pre className={styles.pre} aria-label="System prompt">
        {view.system}
      </pre>
      <p className={styles.muted}>Each message is sent like this, after the remembered chat:</p>
      <pre className={styles.pre} aria-label="Message format">
        {view.userTurn}
      </pre>
      <details>
        <summary>Tool definitions ({view.tools.length})</summary>
        <pre className={styles.pre} aria-label="Tool definitions">
          {JSON.stringify(view.tools, null, 2)}
        </pre>
      </details>
    </Card>
  )
}

const Cleared = z.object({ output: z.object({ cleared: z.literal(true) }) })

/** Why a message ran on its model, in the owner's words (route.ts's reasons). */
const REASON_TEXT: Record<string, string> = {
  plain: 'a plain message',
  explicit: 'you picked it',
  analysis: 'it asked for analysis',
  long: 'a long message',
  portals: 'it touched many portals',
  sticky: 'a follow-up',
  retry: 'retried after the chat model',
}

/** Why a message carried the portals it did, in the owner's words (select.ts's reasons). */
const PORTAL_REASON_TEXT: Record<string, string> = {
  named: 'named in the message',
  recent: 'the last message’s, a follow-up',
  'follow-up': 'a follow-up to a message that left none, so all',
  router: 'picked by a quick check',
  'router-none': 'none needed, by a quick check',
  many: 'more than four were named',
  few: 'there are only a few',
  think: '/think with none named',
  'low-budget': 'low-budget mode',
  'router-failed': 'the quick check failed',
  'router-wide': 'the quick check picked over half',
}

/** Which portals' tools a message carried, and why (#140). */
function portalLine(out: z.output<typeof AskOutput>['output']): string | null {
  const why = out.portalReason
  if (why == null) return null
  const which = out.allPortals === true ? 'all' : (out.portals ?? []).join(', ') || 'none'
  return `Portals: ${which} (${PORTAL_REASON_TEXT[why] ?? why})`
}

function TryCard() {
  const client = useCore()
  const [text, setText] = useState('')
  /** A model picked for the message, or '' to let routing pick. */
  const [model, setModel] = useState('')
  const ask = useMutation<
    z.output<typeof AskOutput>['output'],
    CoreError,
    { text: string; model?: string }
  >({
    mutationFn: async (body) =>
      (await client.request('POST', '/v1/actions/assistant.ask', AskOutput, { body })).output,
  })
  const reset = useMutation<unknown, CoreError>({
    mutationFn: () => client.request('POST', '/v1/actions/assistant.reset', Cleared, { body: {} }),
    onSuccess: () => {
      ask.reset()
    },
  })
  const submit = (e: SyntheticEvent) => {
    e.preventDefault()
    if (text.trim() !== '') ask.mutate({ text: text.trim(), ...(model === '' ? {} : { model }) })
  }
  return (
    <Card title="Try it" accent="gold">
      <p className={styles.muted}>
        Asks the assistant as a Telegram message would, with the same tools. These are real AI
        calls, counted against your caps.
      </p>
      <form className={styles.actions} onSubmit={submit}>
        <input
          aria-label="Message to the assistant"
          className={styles.grow}
          value={text}
          maxLength={4000}
          placeholder="Are the lights on?"
          onChange={(e) => {
            setText(e.currentTarget.value)
          }}
        />
        <select
          aria-label="Model for this message"
          value={model}
          onChange={(e) => {
            setModel(e.currentTarget.value)
          }}
        >
          <option value="">Auto</option>
          {AI_MODELS.map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
        <Button type="submit" disabled={ask.isPending}>
          {ask.isPending ? 'Asking…' : 'Ask'}
        </Button>
        <Button
          disabled={reset.isPending}
          onClick={() => {
            reset.mutate()
          }}
        >
          Forget the chat
        </Button>
      </form>
      {ask.error !== null && (
        <p className={styles.error} role="alert">
          {ask.error.message}
        </p>
      )}
      {ask.data !== undefined && (
        <div role="region" aria-label="Answer">
          <p className={styles.answer}>{ask.data.text}</p>
          {ask.data.model !== null && (
            <p className={styles.muted}>
              {ask.data.model}
              {ask.data.reason === null
                ? ''
                : ` (${REASON_TEXT[ask.data.reason] ?? ask.data.reason})`}
            </p>
          )}
          {portalLine(ask.data) !== null && <p className={styles.muted}>{portalLine(ask.data)}</p>}
          <p className={styles.muted}>
            {ask.data.tools.length > 0 ? `Tools: ${ask.data.tools.join(', ')} · ` : ''}
            {String(ask.data.rounds)} {ask.data.rounds === 1 ? 'round' : 'rounds'} · $
            {ask.data.usd.toFixed(4)}
          </p>
        </div>
      )}
      {ask.data?.confirms?.map((c) => (
        <ConfirmBlock key={c.id} confirm={c} />
      ))}
      {reset.isSuccess && ask.data === undefined && <p className={styles.ok}>Chat forgotten.</p>}
    </Card>
  )
}

/**
 * A question the answer left (#290): a rule's change or removal, with Confirm and Cancel. The
 * press goes to core's question, which runs once and only within its 10 minutes; its words
 * replace the block.
 */
function ConfirmBlock({
  confirm,
}: {
  confirm: { id: number; title: string; change: string; detail: string }
}) {
  const client = useCore()
  const queryClient = useQueryClient()
  const press = useMutation<string, CoreError, 'confirm' | 'cancel'>({
    // The rules changed: the page's settings are read again, so a later Save can't undo it.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: coreKey(VIEW) }),
    mutationFn: async (button) =>
      (
        await client.request('POST', `/v1/confirms/${String(confirm.id)}/press`, ConfirmPressed, {
          body: { button },
        })
      ).result,
  })
  return (
    <div role="region" aria-label={confirm.title}>
      <p>
        <strong>{confirm.title}</strong>
      </p>
      {press.data !== undefined ? (
        <p className={styles.ok}>{press.data}</p>
      ) : (
        <>
          <p>Change: {confirm.change}</p>
          <p className={styles.muted}>{confirm.detail}</p>
          <div className={styles.actions}>
            <Button
              disabled={press.isPending}
              onClick={() => {
                press.mutate('confirm')
              }}
            >
              Confirm
            </Button>
            <Button
              disabled={press.isPending}
              onClick={() => {
                press.mutate('cancel')
              }}
            >
              Cancel
            </Button>
          </div>
        </>
      )}
      {press.error !== null && (
        <p className={styles.error} role="alert">
          {press.error.message}
        </p>
      )}
    </div>
  )
}
