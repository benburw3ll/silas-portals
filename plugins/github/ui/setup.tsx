// The token's set-up in the body (#1244, ADR-0067): three steps, each with its state and one
// button, wherever no token is stored or the stored one can't read boards. "Make a classic token"
// opens GitHub's new-token page with the project and repo scopes ticked; "Store it" is the one
// line that stores it with the installed app's command line, which reads it from a prompt that
// hides it (core has no path for a body to store a secret, and a secret never goes on a command
// line); "Check again", the one blue button, asks GitHub again and reads the boards again. The
// steps clear once the token has both scopes. A step is done once its button was pressed, or once
// the token shows it done; nothing is green.
import { NOT_SET_UP } from '@silas/sdk'
import { CoreError } from '@silas/sdk/client'
import { useAction } from '@silas/sdk/react'
import { Button } from '@silas/ui'
import { Fragment, useState, type CSSProperties, type ReactNode } from 'react'
import {
  BOARD_SCOPE,
  boards,
  board,
  ISSUE_SCOPE,
  NEW_TOKEN_URL,
  refresh,
  refreshBoards,
  status,
} from '../contract.ts'
import { muted, number, openOnGitHub, StateLine } from './shared.tsx'

/**
 * The line that stores the token, for the owner's own PowerShell: it asks for the token without
 * showing it and passes it to `cli secrets set github.token` on stdin.
 */
export const STORE_LINE =
  `$app = "$env:LOCALAPPDATA\\Programs\\SilasPortals"; ` +
  `(New-Object Net.NetworkCredential('', (Read-Host 'Paste the token' -AsSecureString))).Password` +
  ` | & "$app\\node.exe" "$app\\core\\cli.mjs" secrets set github.token`

/** The amber line above the steps when the stored token can't read boards. */
export const NEED_WORDS = {
  'needs-classic': 'Boards need a classic token',
  'needs-project': "The token can't read boards: it needs the project scope",
} as const

const stepsStyle: CSSProperties = {
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'grid',
  gap: 12,
}
const code: CSSProperties = {
  ...number,
  display: 'block',
  minWidth: 0,
  fontSize: 11,
  lineHeight: 1.45,
  // Wraps at the spaces, never inside a word; sideways only past the block's width.
  whiteSpace: 'normal',
  overflowWrap: 'break-word',
  overflowX: 'auto',
  padding: '6px 8px',
  border: '1px solid var(--wb-control-border)',
  borderRadius: 'var(--wb-control-radius)',
  background: 'var(--wb-control-bg)',
  color: 'var(--wb-text-secondary)',
}

type StepState = 'done' | 'now' | 'later'

/** One step: its number (a ✓ once done), its name, what to do, and its one button. */
function Step(props: {
  n: number
  title: string
  state: StepState
  children: ReactNode
  button: ReactNode
}) {
  const later = props.state === 'later'
  return (
    <li
      data-step={props.n}
      data-state={props.state}
      aria-current={props.state === 'now' ? 'step' : undefined}
      style={{ display: 'grid', gridTemplateColumns: '18px minmax(0, 1fr)', columnGap: 8 }}
    >
      <span
        aria-label={props.state === 'done' ? 'Done' : undefined}
        style={{
          ...number,
          fontSize: 12,
          color: props.state === 'now' ? 'var(--wb-text)' : 'var(--wb-text-muted)',
        }}
      >
        {props.state === 'done' ? '✓' : props.n}
      </span>
      <div style={{ display: 'grid', gap: 6, minWidth: 0 }}>
        <p
          style={{
            margin: 0,
            fontSize: 13,
            fontWeight: 600,
            color: later ? 'var(--wb-text-muted)' : 'var(--wb-text)',
          }}
        >
          {props.title}
        </p>
        <div style={{ ...muted, display: 'grid', gap: 6 }}>{props.children}</div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {props.button}
        </div>
      </div>
    </li>
  )
}

/** Writes `text` to the clipboard in the press; where there is none, the line is still there. */
function copyText(text: string): void {
  try {
    navigator.clipboard.writeText(text).catch(() => undefined)
  } catch {
    // No clipboard in this window: the owner can select the line.
  }
}

/** What Check again found wrong: amber while no token is stored, else red. */
interface Problem {
  tone: 'warn' | 'bad'
  words: string
}
const problemOf = (err: unknown): Problem =>
  err instanceof CoreError && err.code === NOT_SET_UP
    ? { tone: 'warn', words: 'No token is stored yet: run the line in step 2.' }
    : { tone: 'bad', words: err instanceof Error ? err.message : String(err) }

/**
 * The three steps. `words` is the amber line above them: what the stored token lacks
 * (NEED_WORDS) or why the first look failed; none while no token is stored, as the steps say that
 * themselves (#1496). A stored token of the wrong kind or scope is made again and stored again, so
 * the steps start at the first either way.
 */
export function TokenSetup({
  words,
  need,
}: {
  words?: string
  need: 'token' | keyof typeof NEED_WORDS
}) {
  const [opened, setOpened] = useState(false)
  const [copied, setCopied] = useState(false)
  const [problem, setProblem] = useState<Problem | null>(null)
  const look = useAction(refresh, { invalidates: [status] })
  const read = useAction(refreshBoards, { invalidates: [boards, board] })
  const busy = look.isPending || read.isPending
  const at = !opened ? 0 : !copied ? 1 : 2
  const stateOf = (n: number): StepState => (n < at ? 'done' : n === at ? 'now' : 'later')
  const check = async () => {
    setProblem(null)
    try {
      await look.mutateAsync({})
      await read.mutateAsync({})
    } catch (err) {
      setProblem(problemOf(err))
    }
  }
  return (
    <section
      aria-label="Set-up"
      data-gh-setup={need}
      style={{ display: 'grid', gap: 12, minWidth: 0, maxWidth: 560 }}
    >
      {words !== undefined && <StateLine tone="warn">{words}</StateLine>}
      <ol style={stepsStyle}>
        <Step
          n={1}
          title="Make a classic token"
          state={stateOf(0)}
          button={
            <Button
              onClick={() => {
                openOnGitHub(NEW_TOKEN_URL)
                setOpened(true)
              }}
            >
              Open GitHub
            </Button>
          }
        >
          <span>
            GitHub's page opens with the <span style={number}>{BOARD_SCOPE}</span> and{' '}
            <span style={number}>{ISSUE_SCOPE}</span> scopes ticked. Choose when it expires, press
            Generate token, and keep the page open: the token shows only once.
          </span>
        </Step>
        <Step
          n={2}
          title="Store it"
          state={stateOf(1)}
          button={
            <Button
              disabled={busy}
              onClick={() => {
                copyText(STORE_LINE)
                setOpened(true)
                setCopied(true)
              }}
            >
              {copied ? 'Copied' : 'Copy the line'}
            </Button>
          }
        >
          <span>
            Run this line in PowerShell, and paste the token from GitHub's page when it asks.
            Copying the line takes the place of what you copied last, so copy the token on GitHub
            after it.
          </span>
          <code style={code} aria-label="The line that stores the token">
            {/* Each word kept whole, so the line breaks only at its spaces, never after a dash. */}
            {STORE_LINE.split(' ').map((word, i) => (
              <Fragment key={i}>
                {i > 0 && ' '}
                <span style={{ whiteSpace: 'nowrap' }}>{word}</span>
              </Fragment>
            ))}
          </code>
        </Step>
        <Step
          n={3}
          title="Check again"
          state={stateOf(2)}
          button={
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => {
                void check()
              }}
            >
              {busy ? 'Checking…' : 'Check again'}
            </Button>
          }
        >
          <span>Silas asks GitHub with the stored token, then reads the boards.</span>
        </Step>
      </ol>
      {problem !== null && <StateLine tone={problem.tone}>{problem.words}</StateLine>}
    </section>
  )
}
