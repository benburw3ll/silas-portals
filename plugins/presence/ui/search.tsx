// "Find my phone" (O46, ADR-0087 decision 2; docs/design/v1-screens.md section 10, "Not set up"):
// one button, then one line per step of the search while it is on, read once a second from
// presence.searchStatus and never otherwise. "Found it." comes with a name already filled and
// Keep; a search that can't finish says what to do in one plain line, with Try again. Nothing of
// another device reaches the body: an answer holds a step and nothing else.
import { useAction, useCore } from '@silas/sdk/react'
import { Button } from '@silas/ui'
import { useEffect, useState } from 'react'
import {
  DeviceName,
  searchKeep,
  searchStart,
  searchStatus,
  status,
  type SearchStep,
} from '../contract.ts'
import { Failure, field, isPaused, list, muted, row, stack, text } from './shared.tsx'

/** How often the body reads the search's step while one is on. */
export const SEARCH_POLL_MS = 1000

/** The steps that end a search: the body stops reading at any of them. */
const ENDS: ReadonlySet<SearchStep> = new Set([
  'found',
  'rotating',
  'unclear',
  'none',
  'expired',
  'off',
])

/** What to do when a search can't finish, in one plain line each. */
const STUCK = {
  rotating:
    "Your phone uses a new Wi-Fi address each time it joins. In the phone's Wi-Fi settings for this network, set Private Wi-Fi Address to Fixed, then try again.",
  unclear:
    "More than one device left the Wi-Fi just then. Try again, and switch off only the phone's Wi-Fi.",
  none: "No other device answers on this PC's network. Put the phone on the same Wi-Fi as this PC, then try again.",
  expired: 'That took longer than three minutes. Try again.',
  unreached: "That didn't reach the hub. Try again.",
} as const
type Stuck = keyof typeof STUCK
const isStuck = (step: string): step is Stuck => Object.hasOwn(STUCK, step)

/** A refusal's code from core, or null. */
const codeOf = (err: unknown): unknown =>
  typeof err === 'object' && err !== null && 'code' in err ? err.code : null

/** Where the search stands here: its step and how many answers came, so each answer reads anew. */
interface Seen {
  step: SearchStep | 'unreached'
  n: number
}

export function Search({ offline, onPaused }: { offline: boolean; onPaused: () => void }) {
  const core = useCore()
  const [seen, setSeen] = useState<Seen | null>(null)
  const [starting, setStarting] = useState(false)
  const [name, setName] = useState('Phone')
  const keep = useAction(searchKeep, { invalidates: [status] })
  const answer = (step: Seen['step']) => {
    setSeen((was) => ({ step, n: (was?.n ?? 0) + 1 }))
  }

  // The one timer in the body: while a search is on, its step is read a second after the last
  // answer, and never once it ends.
  useEffect(() => {
    if (seen === null || seen.step === 'unreached' || ENDS.has(seen.step)) return
    const timer = setTimeout(() => {
      core.call(searchStatus, {}).then(
        (s) => {
          setSeen((was) => ({ step: s.step, n: (was?.n ?? 0) + 1 }))
        },
        () => {
          setSeen((was) => ({ step: 'unreached', n: (was?.n ?? 0) + 1 }))
        },
      )
    }, SEARCH_POLL_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [seen, core])

  async function start() {
    setStarting(true)
    keep.reset()
    try {
      answer((await core.call(searchStart, {})).step)
      setName('Phone')
    } catch (err) {
      // Paused on the way: the body reads the status again and shows the pause instead.
      if (isPaused(err)) onPaused()
      // A search already on (this body was opened again mid-search): read its step and follow it.
      answer(codeOf(err) === 'busy' ? 'turn-wifi-off' : 'unreached')
    } finally {
      setStarting(false)
    }
  }

  const step = seen === null || seen.step === 'off' ? null : seen.step
  const id = name.trim()
  const named = DeviceName.safeParse(id).success

  if (step === null) {
    return (
      <div style={stack} data-testid="presence-search">
        <p style={row}>
          <Button
            variant="primary"
            disabled={offline || starting}
            onClick={() => {
              void start()
            }}
          >
            Find my phone
          </Button>
        </p>
        <p style={muted}>
          Presence looks at the home Wi-Fi to see which device is your phone, and keeps no other
          device.
        </p>
      </div>
    )
  }

  if (isStuck(step)) {
    return (
      <div style={stack} data-testid="presence-search">
        <Failure testId="presence-search-stuck">{STUCK[step]}</Failure>
        <p style={row}>
          <Button
            disabled={offline || starting}
            onClick={() => {
              void start()
            }}
          >
            Try again
          </Button>
        </p>
      </div>
    )
  }

  // The steps so far: the current one in the body's text, the finished ones muted.
  const now = step === 'turn-wifi-off' ? 0 : step === 'turn-wifi-on' ? 1 : 2
  const shade = (i: number) => (i === now ? text : muted)
  return (
    <div style={stack} data-testid="presence-search">
      <ol aria-live="polite" style={{ ...list, ...stack }}>
        <li style={shade(0)}>Turn Wi-Fi off on your phone.</li>
        {now >= 1 ? <li style={shade(1)}>Now turn it back on.</li> : null}
        {now === 2 ? <li style={shade(2)}>Found it.</li> : null}
      </ol>
      {step === 'found' ? (
        <form
          aria-label="Keep the phone"
          style={{ ...row, flexWrap: 'wrap' }}
          onSubmit={(e) => {
            e.preventDefault()
            if (!named || keep.isPending) return
            keep.mutate(
              { id },
              {
                // Found but not kept in the search's three minutes: the hub forgot the device, so
                // the panel says so and offers a new search.
                onError: (err) => {
                  if (err.code === 'nothing_found') answer('expired')
                },
              },
            )
          }}
        >
          <input
            aria-label="Name"
            autoComplete="off"
            spellCheck={false}
            maxLength={32}
            style={{ ...field, flex: 1 }}
            value={name}
            onChange={(e) => {
              setName(e.target.value)
            }}
          />
          <Button type="submit" variant="primary" disabled={!named || keep.isPending || offline}>
            Keep
          </Button>
          {keep.isError ? <Failure>That didn&apos;t work. Try again.</Failure> : null}
        </form>
      ) : null}
    </div>
  )
}
