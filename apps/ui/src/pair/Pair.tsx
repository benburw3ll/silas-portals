// The pair page (#75, #99): https://<hub>/pair#<code>, served by core's screens listener. The code
// comes in the address's fragment, which no request carries, and the page takes it out of the
// address bar at once, so it isn't left in the history. One press trades it for this browser's
// device cookie (POST /v1/pair), then the hub page opens. No token is ever in the page.
import { Button } from '@silas/ui'
import { useEffect, useState, type SyntheticEvent } from 'react'
import styles from './Pair.module.css'

/** The code from the fragment, if any, once the address bar no longer shows it. */
export function takeCode(loc: Pick<Location, 'hash' | 'pathname' | 'search'>, h: History): string {
  const raw = loc.hash.replace(/^#/, '')
  // Out of the address bar first, so a fragment that doesn't decode still leaves no code behind.
  if (raw !== '') h.replaceState(null, '', loc.pathname + loc.search)
  try {
    return decodeURIComponent(raw).trim()
  } catch {
    return raw.trim()
  }
}

type Phase = { kind: 'idle' } | { kind: 'busy' } | { kind: 'failed'; message: string }

const FAILED: Readonly<Record<number, string>> = {
  401: 'That code is wrong, used or expired. Make a new one on the hub: Settings → Devices.',
  429: 'Too many tries. Wait a minute, then try again.',
}

export function Pair({
  initial,
  post = (body) =>
    fetch('/v1/pair', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'same-origin',
    }),
  done = () => {
    location.replace('/hub.html')
  },
}: {
  initial: string
  post?: (body: { code: string; client: 'browser' }) => Promise<Response>
  done?: () => void
}) {
  const [code, setCode] = useState(initial)
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  // A pair link opened while this page is already open changes only the fragment: its code is
  // taken the same way, out of the address bar too.
  useEffect(() => {
    const onHash = () => {
      const next = takeCode(location, history)
      if (next === '') return
      setCode(next)
      setPhase({ kind: 'idle' })
    }
    window.addEventListener('hashchange', onHash)
    return () => {
      window.removeEventListener('hashchange', onHash)
    }
  }, [])
  const submit = (e: SyntheticEvent) => {
    e.preventDefault()
    setPhase({ kind: 'busy' })
    post({ code: code.trim(), client: 'browser' }).then(
      (res) => {
        if (res.ok) done()
        else {
          setPhase({
            kind: 'failed',
            message:
              FAILED[res.status] ?? `The hub couldn't pair this browser (${String(res.status)}).`,
          })
        }
      },
      () => {
        setPhase({ kind: 'failed', message: "The hub isn't reachable. Is the private network on?" })
      },
    )
  }
  return (
    <main className={styles.page}>
      <h1>Pair this browser</h1>
      <p>
        Make a code on the hub (Settings → Devices), then pair this browser with it. A paired
        browser shows the portals; settings stay on the hub.
      </p>
      <form className={styles.form} onSubmit={submit}>
        <label>
          Code{' '}
          <input
            value={code}
            autoComplete="off"
            spellCheck={false}
            placeholder="ABCD-EFGH"
            maxLength={16}
            onChange={(e) => {
              setCode(e.target.value)
            }}
          />
        </label>
        <Button type="submit" disabled={phase.kind === 'busy' || code.trim() === ''}>
          Pair this browser
        </Button>
      </form>
      {phase.kind === 'failed' && (
        <p className={styles.error} role="alert">
          {phase.message}
        </p>
      )}
    </main>
  )
}
