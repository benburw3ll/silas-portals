// The Items card (#1379) and its "Add items" fold (#1377): where the phone is, then one row per
// Find My item, each by the named place it reached or left ("At Place A since 14:05", "Left
// Place A at 09:10", "Not at a place you named") and how long ago it reported, with Rename and
// Remove. Where a step is missing it shows that step with one button instead of a blank. No
// coordinate and no map link are ever here (the owner finds things in Apple's Find My app), and
// nothing polls: it reads presence.items and presence.findMy on open and on presence.updated.
// The fold is ./add-items.tsx.
import { useAction, useOwner, useQuery } from '@silas/sdk/react'
import { Button, Card, formatAge, Num } from '@silas/ui'
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import {
  findMy,
  ItemLabel,
  items,
  kept,
  places,
  removeItem,
  renameItem,
  status,
  updated,
  type FindMy,
  type Item,
  type PlaceChange,
} from '../contract.ts'
import { alertLine, block, field, line, quiet, row, type AppleSteps } from './apple.tsx'
import { AddItems } from './add-items.tsx'
import { PLACE_LABEL_ID } from './places.tsx'

const name: CSSProperties = {
  display: 'block',
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  color: 'var(--wb-text)',
}
const under: CSSProperties = { display: 'block', fontSize: 12, color: 'var(--wb-text-muted)' }

/** The clock for the ages: once a minute. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now())
    }, 60_000)
    return () => {
      clearInterval(timer)
    }
  }, [])
  return now
}

/** "14:05" today, "Tue 14:05" this week, "2 Dec 14:05" before that, in the owner's time zone. */
function useWhen(now: number): (at: string) => string {
  const timeZone = useOwner()?.timeZone
  const day = new Intl.DateTimeFormat('en-CA', { dateStyle: 'short', timeZone })
  const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone })
  const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'short', timeZone })
  const date = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', timeZone })
  return (at) => {
    const t = Date.parse(at)
    if (day.format(t) === day.format(now)) return clock.format(t)
    const before = now - t < 6 * 86_400_000 ? weekday.format(t) : date.format(t)
    return `${before} ${clock.format(t)}`
  }
}

/** Where something is, from its newest arrival or departure, by the place's label. */
export function whereText(
  last: PlaceChange | null,
  labels: ReadonlyMap<string, string>,
  when: (at: string) => string,
): string {
  if (last === null) return 'Not at a place you named'
  const place = labels.get(last.placeId) ?? 'a place'
  return last.kind === 'at'
    ? `At ${place} since ${when(last.at)}`
    : `Left ${place} at ${when(last.at)}`
}

/** "seen 12 min ago", "reported just now": the age in the number face. */
function Ago({ verb, at, now }: { verb: string; at: string; now: number }) {
  const ms = Math.max(0, now - Date.parse(at))
  return ms < 60_000 ? (
    <>{verb} just now</>
  ) : (
    <>
      {verb} <Num>{formatAge(ms)}</Num> ago
    </>
  )
}

interface Step {
  text: string
  /** The one button, when the owner can take the step here. */
  button?: { label: string; act: () => void; busy?: boolean }
}

/** A step in place of a blank: what is missing, and the one button that does it. */
function StepLine({ step, offline, testId }: { step: Step; offline: boolean; testId: string }) {
  return (
    <p data-testid={testId} style={{ ...row, margin: 0 }}>
      <span style={{ flex: 1, minWidth: 0 }}>{step.text}</span>
      {step.button === undefined ? null : (
        <Button disabled={offline || step.button.busy === true} onClick={step.button.act}>
          {step.button.label}
        </Button>
      )}
    </p>
  )
}

/**
 * The phone's missing step, in order, or null once it can be followed. While paused a step that
 * would ask Apple (signing in, listing the devices) is said without its button.
 */
function phoneStep(
  fm: FindMy,
  placeCount: number,
  steps: AppleSteps,
  paused: boolean,
): Step | null {
  const { phone } = fm
  if (phone.state !== 'signed_in') {
    const again = phone.state === 'reauth_needed'
    const text = again
      ? 'Apple wants a new code for the phone.'
      : 'Sign in to Apple to follow the phone.'
    if (!phone.canSignIn || paused) return { text }
    return {
      text,
      button: {
        label: again ? 'Sign in again' : 'Sign in',
        act: () => {
          steps.signIn('phone')
        },
      },
    }
  }
  if (phone.deviceId === null) {
    const text = 'Choose which device is the phone.'
    if (paused) return { text }
    return {
      text,
      button: { label: 'Choose the phone', act: steps.choosePhone, busy: steps.devices.isPending },
    }
  }
  if (placeCount === 0) {
    return {
      text: 'Name a place, so the phone has somewhere to be.',
      button: {
        label: 'Add a place',
        act: () => {
          document.getElementById(PLACE_LABEL_ID)?.focus()
        },
      },
    }
  }
  return null
}

/** One item: its label, where it is and how long ago it reported, Rename and Remove. */
function ItemRow(props: {
  item: Item
  labels: ReadonlyMap<string, string>
  when: (at: string) => string
  now: number
  offline: boolean
}) {
  const { item, offline } = props
  const refresh = { invalidates: [items, findMy, kept] }
  const rename = useAction(renameItem, refresh)
  const remove = useAction(removeItem, refresh)
  const [mode, setMode] = useState<'view' | 'rename' | 'remove'>('view')
  const [draft, setDraft] = useState(item.label)
  const label = ItemLabel.safeParse(draft)
  const failed = [rename, remove].reduce((a, b) => (b.submittedAt > a.submittedAt ? b : a)).error

  let body
  if (mode === 'rename') {
    body = (
      <form
        aria-label={`Rename ${item.label}`}
        style={{ ...row }}
        onSubmit={(e) => {
          e.preventDefault()
          if (!label.success) return
          rename.mutate(
            { id: item.id, label: label.data },
            {
              onSuccess: () => {
                setMode('view')
              },
            },
          )
        }}
      >
        <input
          aria-label="Name"
          autoFocus
          maxLength={40}
          style={field}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setMode('view')
          }}
        />
        <Button type="submit" disabled={!label.success || offline || rename.isPending}>
          Save
        </Button>
        <Button
          onClick={() => {
            setMode('view')
          }}
        >
          Cancel
        </Button>
      </form>
    )
  } else if (mode === 'remove') {
    // Remove asks once more in the row's place, and says the key goes too.
    body = (
      <div role="group" aria-label={`Remove ${item.label}?`} style={{ ...row }}>
        <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
          Remove {item.label}? Its key is deleted too, so it is followed again only once you add it
          from an export.
        </span>
        <Button
          disabled={offline || remove.isPending}
          onClick={() => {
            remove.mutate(
              { id: item.id },
              {
                onSettled: () => {
                  setMode('view')
                },
              },
            )
          }}
        >
          Yes, remove
        </Button>
        <Button
          autoFocus
          onClick={() => {
            setMode('view')
          }}
        >
          Keep
        </Button>
      </div>
    )
  } else {
    body = (
      <div style={{ ...row, alignItems: 'flex-start' }}>
        <span style={{ flex: 1, minWidth: 0 }}>
          <span style={name} title={item.label}>
            {item.label}
          </span>
          <span style={under} data-testid="presence-item-where">
            {whereText(item.last, props.labels, props.when)}
            {item.reportedAt === null ? null : (
              <>
                {' · '}
                <Ago verb="reported" at={item.reportedAt} now={props.now} />
              </>
            )}
            {item.hasKey ? null : ' · no key held'}
          </span>
        </span>
        <Button
          style={quiet}
          aria-label={`Rename ${item.label}`}
          disabled={offline}
          onClick={() => {
            setDraft(item.label)
            setMode('rename')
          }}
        >
          Rename
        </Button>
        <Button
          style={quiet}
          aria-label={`Remove ${item.label}`}
          disabled={offline}
          onClick={() => {
            setMode('remove')
          }}
        >
          Remove
        </Button>
      </div>
    )
  }
  return (
    <li style={block}>
      {body}
      {failed === null ? null : (
        <p role="alert" style={{ ...alertLine, margin: 0 }}>
          That didn&apos;t work: {failed.message}
        </p>
      )}
    </li>
  )
}

export function ItemsCard({ offline, steps }: { offline: boolean; steps: AppleSteps }) {
  const list = useQuery(items, {}, { refreshOn: [updated] })
  const read = useQuery(findMy, {}, { refreshOn: [updated] })
  const named = useQuery(places, {})
  const state = useQuery(status, {}, { refreshOn: [updated] })
  // While paused nothing is asked of Apple: the steps that would ask lose their buttons.
  const paused = state.data?.paused === true
  const now = useNow()
  const when = useWhen(now)
  const [adding, setAdding] = useState(false)
  const labels = new Map((named.data?.places ?? []).map((p) => [p.id, p.label]))
  const fm = read.data
  const all = list.data?.items ?? []

  let phone: ReactNode = null
  if (fm?.helper === true) {
    const step = phoneStep(fm, named.data?.places.length ?? 0, steps, paused)
    phone =
      step !== null ? (
        <StepLine step={step} offline={offline} testId="presence-phone" />
      ) : (
        <p data-testid="presence-phone" style={{ ...row, margin: 0, flexWrap: 'wrap' }}>
          <span style={{ color: 'var(--wb-text)' }}>Phone</span>
          <span style={{ color: 'var(--wb-text-secondary)' }}>
            {whereText(fm.phone.last, labels, when)}
            {fm.phone.seenAt === null ? null : (
              <>
                {' · '}
                <Ago verb="seen" at={fm.phone.seenAt} now={now} />
              </>
            )}
          </span>
        </p>
      )
  }

  let body: ReactNode
  if (fm === undefined || list.data === undefined) {
    body = <p style={line}>Loading…</p>
  } else if (fm.items.state === 'reauth_needed') {
    // The step in place of the list: the items aren't heard from until the owner signs in.
    const text = 'Apple wants a new code for the items.'
    body = (
      <StepLine
        testId="presence-items-step"
        offline={offline}
        step={
          paused
            ? { text }
            : fm.items.canSignIn
              ? {
                  text,
                  button: {
                    label: 'Sign in again',
                    act: () => {
                      steps.signIn('items')
                    },
                  },
                }
              : { text: `${text} Signing in waits on a fix to the library that reads Find My.` }
        }
      />
    )
  } else if (all.length === 0) {
    body =
      fm.items.keys === 0 && !adding ? (
        <StepLine
          testId="presence-items-step"
          offline={offline}
          step={{
            text: 'No items yet.',
            button: {
              label: 'Add items from your export',
              act: () => {
                setAdding(true)
              },
            },
          }}
        />
      ) : (
        <p style={line}>No items yet.</p>
      )
  } else {
    body = (
      <ul data-testid="presence-items" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {all.map((item) => (
          <ItemRow
            key={item.id}
            item={item}
            labels={labels}
            when={when}
            now={now}
            offline={offline}
          />
        ))}
      </ul>
    )
  }

  return (
    <Card title="Items">
      {/* A card's own child carries no inline style: the focus view reads those as sized frames. */}
      <div>
        <div style={{ display: 'grid', gap: 8 }}>
          {phone}
          {body}
          {adding ? (
            <AddItems
              offline={offline}
              onAdded={() => {
                void list.refetch()
                void read.refetch()
              }}
              onClose={() => {
                setAdding(false)
              }}
            />
          ) : fm === undefined || (all.length === 0 && fm.items.keys === 0) ? null : (
            <p style={{ ...row, margin: 0 }}>
              <Button
                style={quiet}
                aria-expanded={false}
                disabled={offline}
                onClick={() => {
                  setAdding(true)
                }}
              >
                Add items
              </Button>
            </p>
          )}
        </div>
      </div>
    </Card>
  )
}
