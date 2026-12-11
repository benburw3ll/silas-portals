// The Proposals inbox (#148, docs/design/v1-screens.md section 4): what the assistant suggested
// on its own, waiting for the owner's yes. Waiting on the left, the selected one in the middle,
// History on the right. The page only calls core's routes; core decides what applies.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { AutomationParam } from '@silas/sdk'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Button, Card, Chip, Toggle, type Tone } from '@silas/ui'
import { useState, type SyntheticEvent } from 'react'
import { z } from 'zod'
import { coreKey, ProposalAnswer, ProposalsView, useCoreGet, type ProposalView } from './api.ts'
import styles from './Hub.module.css'
import { MEMORY_KEY } from './memoryApi.ts'

export const INBOX = '/v1/proposals'

const DAY_MS = 86_400_000

/** "6 days left", or "Expires today" under a day; warn under two days. */
export function timeLeft(expires: string, now: number): { text: string; tone: Tone } {
  const ms = Date.parse(expires) - now
  const days = Math.floor(ms / DAY_MS)
  return {
    text: ms < DAY_MS ? 'Expires today' : `${String(days)} day${days === 1 ? '' : 's'} left`,
    tone: ms < 2 * DAY_MS ? 'warn' : 'neutral',
  }
}

/** Each state's word and tone in History; the API's `rejected` is "Declined" here, and only here. */
const OUTCOME: Record<ProposalView['state'], { word: string; tone: Tone }> = {
  pending: { word: 'Waiting', tone: 'info' },
  approved: { word: 'Approved', tone: 'neutral' },
  rejected: { word: 'Declined', tone: 'neutral' },
  expired: { word: 'Expired', tone: 'neutral' },
  superseded: { word: 'Replaced by an edit', tone: 'neutral' },
  failed: { word: 'Failed', tone: 'bad' },
}

/** Why core refused a decision or an edit, in plain words; anything else keeps core's message. */
const REFUSED: Record<string, string> = {
  expired: 'it has expired',
  not_pending: 'it was already decided',
  unknown_proposal: 'it no longer exists',
  duplicate: 'the same change is already waiting',
  declined_before: 'the owner declined the same change before',
  too_many_pending: 'too many proposals are waiting',
  daily_limit: 'the limit of edits for today is reached',
  invalid_proposal: 'the change does not fit what this kind of proposal allows',
  invalid_input: 'core could not read the form',
}
const refused = (e: CoreError) => REFUSED[e.code] ?? e.message

/**
 * The reads an approved proposal changes, by its kind (core's proposals/appliers.ts): read again
 * at once, so the automation it made shows beside the inbox and the other pages don't show the
 * settings from before it.
 */
const APPLIED_TO: Readonly<Record<string, readonly string[]>> = {
  automation: ['/v1/automations'],
  rule: ['/v1/assistant'],
  nudge: ['/v1/masters', '/v1/nudges'],
  checkin: ['/v1/masters', '/v1/nudges'],
  may: ['/v1/masters'],
}

/** The payload parts the hub reads; core checked the whole payload when it was stored. */
const RulePayload = z.looseObject({ text: z.string() })
const AutomationPayload = z.looseObject({
  title: z.string(),
  spec: z.looseObject({ params: z.record(z.string(), AutomationParam).optional() }),
  params: z.record(z.string(), z.unknown()).optional(),
})
type ParamDef = z.output<typeof AutomationParam>

interface ParamRow {
  name: string
  def: ParamDef
  value: unknown
}

/** An automation's params with the value that applies: the payload's, else the default. */
function paramRows(payload: unknown): ParamRow[] {
  const p = AutomationPayload.safeParse(payload)
  if (!p.success) return []
  return Object.entries(p.data.spec.params ?? {}).map(([name, def]) => ({
    name,
    def,
    value: p.data.params?.[name] ?? def.default,
  }))
}

function valueText(v: unknown): string {
  if (v === undefined) return 'not set'
  if (typeof v === 'boolean') return v ? 'on' : 'off'
  if (typeof v === 'string' || typeof v === 'number') return String(v)
  return JSON.stringify(v)
}

type Decision = 'approve' | 'reject'
type Answer = z.output<typeof ProposalAnswer>

export function InboxCard({ name, now: fixedNow }: { name: string; now?: number }) {
  const client = useCore()
  const queryClient = useQueryClient()
  const inbox = useCoreGet(INBOX, ProposalsView, { refetchMs: 30_000 })
  const [selectedId, setSelectedId] = useState<number | null>(null)
  // The proposal the Edit form is open on: tied to its id, so the form never moves to another.
  const [editingId, setEditingId] = useState<number | null>(null)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const refresh = () => queryClient.invalidateQueries({ queryKey: coreKey(INBOX) })

  const decide = useMutation<
    Answer,
    CoreError,
    { id: number; decision: Decision; choice?: string }
  >({
    // A kind's own approving button names itself (#513); core checks it against the kind.
    mutationFn: ({ id, decision, choice }) =>
      client.request(
        'POST',
        `${INBOX}/${String(id)}/${decision}`,
        ProposalAnswer,
        choice === undefined ? {} : { body: { choice } },
      ),
    onMutate: () => {
      setNote(null)
    },
    // The note names its proposal: it sits above the next one's card (#897).
    onSuccess: ({ proposal: p }) => {
      const it = `“${p.title}”`
      if (p.state === 'failed') {
        setNote({ ok: false, text: `${it} not applied: ${p.reason ?? 'core gave no reason'}` })
      } else if (p.state === 'approved') {
        setNote({
          ok: true,
          text: p.reason === null ? `${it} approved.` : `${it} approved: ${p.reason}`,
        })
        for (const path of APPLIED_TO[p.kind] ?? []) {
          void queryClient.invalidateQueries({ queryKey: coreKey(path) })
        }
        // A fact: the Memory page reads its facts under its own key.
        if (p.kind === 'memory') void queryClient.invalidateQueries({ queryKey: MEMORY_KEY })
      } else {
        setNote({ ok: true, text: `${it} declined.` })
      }
    },
    // The note sits outside the selected card: after a refusal the list is re-read and the
    // refused proposal may be gone from Waiting, so the note must not land under another one.
    onError: (e, { id, decision }) => {
      const title = pending.find((p) => p.id === id)?.title
      const what = `${decision === 'reject' ? 'declined' : 'approved'}: ${refused(e)}`
      setNote({ ok: false, text: title === undefined ? `Not ${what}` : `“${title}” not ${what}` })
    },
    // A refusal means the proposal changed elsewhere (Telegram, expiry), so the list is re-read.
    onSettled: refresh,
  })
  const edit = useMutation<Answer, CoreError, { id: number; payload: unknown }>({
    mutationFn: ({ id, payload }) =>
      client.request('PATCH', `${INBOX}/${String(id)}`, ProposalAnswer, { body: { payload } }),
    onMutate: () => {
      setNote(null)
    },
    onSuccess: ({ proposal: p }) => {
      // The edit is a new proposal that supersedes this one: select it once the list is back.
      setSelectedId(p.id)
      setEditingId(null)
      setNote({ ok: true, text: 'Saved as a new proposal; the old one is replaced.' })
    },
    onError: (e) => {
      setNote({ ok: false, text: `Not saved: ${refused(e)}` })
      if (e.status === 404 || e.code === 'expired' || e.code === 'not_pending') setEditingId(null)
    },
    onSettled: refresh,
  })

  const data = inbox.data
  const pending = data?.pending ?? []
  const selected = pending.find((p) => p.id === selectedId) ?? pending[0]
  // The time the list was read: it moves with each refetch, and tests can fix it.
  const now = fixedNow ?? inbox.dataUpdatedAt
  const busy = decide.isPending || edit.isPending
  const who = name.trim() === '' ? 'the assistant' : name
  const editing = editingId !== null && editingId === selected?.id
  // The one being edited left Waiting elsewhere (decided over Telegram, or expired): the form
  // closes, rather than open on whichever one is first now, and says why the change went unsaved.
  if (editingId !== null && data !== undefined && !pending.some((p) => p.id === editingId)) {
    const gone = data.history.find((p) => p.id === editingId)
    setEditingId(null)
    setNote({
      ok: false,
      text: `Not saved: ${gone?.state === 'expired' ? REFUSED.expired : REFUSED.not_pending}`,
    })
  }

  const select = (id: number) => {
    setSelectedId(id)
    setEditingId(null)
    setNote(null)
  }

  return (
    <Card
      title="Waiting for your yes"
      aside={
        // Amber: what waits on the owner.
        pending.length > 0 ? <Chip tone="warn">{`${String(pending.length)} waiting`}</Chip> : null
      }
    >
      {inbox.error !== null && <p className={styles.error}>{inbox.error.message}</p>}
      {/* Nothing waiting and nothing decided: one line across the card, not three columns. */}
      {data !== undefined && pending.length === 0 && data.history.length === 0 && (
        <p className={styles.muted}>No proposals waiting for your OK.</p>
      )}
      {data !== undefined && (pending.length > 0 || data.history.length > 0) && (
        // With no history yet, two columns: Waiting has the room (#897).
        <div className={styles.inbox} data-history={data.history.length > 0 || undefined}>
          <div>
            <h3 className={styles.section}>Waiting</h3>
            {pending.length === 0 ? (
              <p className={styles.muted}>No proposals waiting for your OK.</p>
            ) : (
              <ul className={styles.waiting}>
                {pending.map((p) => {
                  const left = timeLeft(p.expires, now)
                  return (
                    <li key={p.id}>
                      <button
                        type="button"
                        className={styles.proposalRow}
                        aria-current={p.id === selected?.id ? 'true' : undefined}
                        onClick={() => {
                          select(p.id)
                        }}
                      >
                        <span className={styles.proposalText}>
                          <span className={styles.proposalTitle}>{p.title}</span>
                          <span className={styles.muted}>{p.change}</span>
                        </span>
                        <Chip tone={left.tone}>{left.text}</Chip>
                        <span className={styles.chevron} aria-hidden>
                          ›
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
          <div>
            {note !== null && (
              <p className={note.ok ? styles.ok : styles.error} role={note.ok ? 'status' : 'alert'}>
                {note.text}
              </p>
            )}
            {selected !== undefined && (
              <div className={styles.selected}>
                <div className={styles.selectedHead}>
                  <h3>{selected.title}</h3>
                  <Chip tone={timeLeft(selected.expires, now).tone}>
                    {timeLeft(selected.expires, now).text}
                  </Chip>
                </div>
                {editing ? (
                  <EditForm
                    key={selected.id}
                    proposal={selected}
                    busy={busy}
                    onSave={(payload) => {
                      edit.mutate({ id: selected.id, payload })
                    }}
                    onCancel={() => {
                      setEditingId(null)
                      setNote(null)
                    }}
                  />
                ) : (
                  <>
                    <h4 className={styles.label}>Why {who} suggested it</h4>
                    <p>{selected.why}</p>
                    <h4 className={styles.label}>Change</h4>
                    <p>{selected.change}</p>
                    {selected.kind === 'automation' && <ParamList payload={selected.payload} />}
                    {selected.buttons !== undefined ? (
                      <div className={styles.actions}>
                        {selected.buttons.map((b, i) => (
                          <Button
                            key={b.id}
                            variant={i === 0 ? 'primary' : 'default'}
                            disabled={busy}
                            onClick={() => {
                              decide.mutate(
                                b.settles === 'approved'
                                  ? { id: selected.id, decision: 'approve', choice: b.id }
                                  : { id: selected.id, decision: 'reject' },
                              )
                            }}
                          >
                            {b.text}
                          </Button>
                        ))}
                      </div>
                    ) : (
                      <div className={styles.actions}>
                        <Button
                          variant="primary"
                          disabled={busy}
                          onClick={() => {
                            decide.mutate({ id: selected.id, decision: 'approve' })
                          }}
                        >
                          Approve
                        </Button>
                        <Button
                          disabled={busy}
                          onClick={() => {
                            setNote(null)
                            setEditingId(selected.id)
                          }}
                        >
                          Edit
                        </Button>
                        <Button
                          disabled={busy}
                          onClick={() => {
                            decide.mutate({ id: selected.id, decision: 'reject' })
                          }}
                        >
                          Decline
                        </Button>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
          {data.history.length > 0 && (
            <div>
              <h3 className={styles.section}>History</h3>
              <ul className={styles.history}>
                {data.history.map((p) => {
                  const o = OUTCOME[p.state]
                  return (
                    <li key={p.id}>
                      <span className={styles.historyHead}>
                        <Chip tone={o.tone}>{o.word}</Chip>
                        <span className={styles.muted}>
                          {new Date(p.decidedAt ?? p.created).toLocaleDateString()}
                        </span>
                      </span>
                      <span>{p.change}</span>
                      {p.reason !== null && (
                        <span className={p.state === 'failed' ? styles.error : styles.muted}>
                          {p.reason}
                        </span>
                      )}
                    </li>
                  )
                })}
              </ul>
            </div>
          )}
        </div>
      )}
    </Card>
  )
}

/** An automation's params as a read-only list: its label and the value that applies. */
function ParamList({ payload }: { payload: unknown }) {
  const rows = paramRows(payload)
  if (rows.length === 0) return null
  return (
    <ul className={styles.list}>
      {rows.map((r) => (
        <li key={r.name}>
          <span>{r.def.label}</span>
          <span>{valueText(r.value)}</span>
        </li>
      ))}
    </ul>
  )
}

/** JSON with every object's keys sorted, so two payloads compare by content. */
function sortedJson(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    typeof x === 'object' && x !== null && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)))
      : x,
  )
}

/** A form value back as the param's type; empty means unset. A bad number goes as typed. */
function paramValue(def: ParamDef, raw: string | boolean): unknown {
  if (typeof raw === 'boolean') return raw
  if (raw === '') return undefined
  if (def.type !== 'number') return raw
  const n = Number(raw)
  return Number.isFinite(n) ? n : raw
}

/**
 * Edit, from the kind's schema: a rule's text, or an automation's name and its params (its
 * trigger and actions stay as they are). Saving makes a new proposal that supersedes this one.
 */
function EditForm({
  proposal,
  busy,
  onSave,
  onCancel,
}: {
  proposal: ProposalView
  busy: boolean
  onSave: (payload: unknown) => void
  onCancel: () => void
}) {
  const rule = proposal.kind === 'rule' ? RulePayload.safeParse(proposal.payload) : null
  const auto = proposal.kind === 'automation' ? AutomationPayload.safeParse(proposal.payload) : null
  const rows = paramRows(proposal.payload)
  const [text, setText] = useState(rule?.success === true ? rule.data.text : '')
  const [title, setTitle] = useState(auto?.success === true ? auto.data.title : '')
  const [values, setValues] = useState<Record<string, string | boolean>>(() =>
    Object.fromEntries(
      rows.map((r) => [
        r.name,
        r.def.type === 'boolean'
          ? r.value === true
          : r.value === undefined
            ? ''
            : String(r.value as string | number),
      ]),
    ),
  )
  const base = proposal.payload as Record<string, unknown>
  /** The payload the form would send. */
  const next = (): Record<string, unknown> => {
    if (rule !== null) return { ...base, text }
    const params: Record<string, unknown> = {}
    for (const r of rows) {
      const v = paramValue(r.def, values[r.name] ?? '')
      if (v !== undefined) params[r.name] = v
    }
    // A new name gets a new slug: core makes one from the title when none is sent.
    const { slug, ...rest } = base
    return {
      ...(title === base.title ? { ...rest, slug } : rest),
      title,
      ...(base.params !== undefined || Object.keys(params).length > 0 ? { params } : {}),
    }
  }
  // Saving an unchanged form would only be refused as a duplicate of this one.
  const unchanged = sortedJson(next()) === sortedJson(base)
  const save = (e: SyntheticEvent) => {
    e.preventDefault()
    if (!unchanged) onSave(next())
  }
  if (rule === null && auto === null) {
    return <p className={styles.muted}>This kind of proposal can only be approved or declined.</p>
  }
  return (
    <form className={styles.form} onSubmit={save}>
      {rule !== null ? (
        <label className={styles.field}>
          Rule text
          <input
            maxLength={300}
            value={text}
            onChange={(e) => {
              setText(e.currentTarget.value.replace(/[\r\n]+/g, ' '))
            }}
          />
        </label>
      ) : (
        <>
          <label className={styles.field}>
            Automation name
            <input
              maxLength={100}
              value={title}
              onChange={(e) => {
                setTitle(e.currentTarget.value)
              }}
            />
          </label>
          {rows.map(({ name, def }) => {
            const v = values[name]
            const set = (next: string | boolean) => {
              setValues({ ...values, [name]: next })
            }
            if (def.type === 'boolean') {
              return (
                <label key={name} className={styles.line}>
                  <Toggle checked={v === true} label={def.label} onChange={set} />
                  {def.label}
                </label>
              )
            }
            return (
              <label key={name} className={styles.field}>
                {def.label}
                <input
                  type={def.type === 'number' ? 'number' : def.type === 'time' ? 'time' : 'text'}
                  min={def.type === 'number' ? def.min : undefined}
                  max={def.type === 'number' ? def.max : undefined}
                  value={typeof v === 'string' ? v : ''}
                  onChange={(e) => {
                    set(e.currentTarget.value)
                  }}
                />
              </label>
            )
          })}
        </>
      )}
      <p className={styles.muted}>Saving sends it back as a new proposal; this one is replaced.</p>
      <div className={styles.actions}>
        <Button type="submit" disabled={busy || unchanged}>
          Save
        </Button>
        <Button disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  )
}
