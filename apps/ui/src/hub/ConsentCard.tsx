// "Where your data may go" on the hub's Settings page (#112): each class of data against each
// destination, one switch a cell, built from what core's /v1/consent answers, so a class or a
// destination core adds shows up by itself. Turning a cell off applies at once; turning one on asks
// first, in place, and only the owner's yes sends `confirm: true`. Secrets go nowhere: their row is
// fixed, with no switch. A cell that isn't as it ships keeps a quiet dot, nothing louder.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Button, Card, Toggle } from '@silas/ui'
import { useState } from 'react'
import { ConsentView, coreKey, useCoreGet } from './api.ts'
import own from './ConsentCard.module.css'
import styles from './Hub.module.css'
import { LoadLine, readFailure } from './LoadLine.tsx'

const CONSENT = '/v1/consent'

/** Core's fixed class: it goes nowhere, so it is never a row with switches. */
const SECRET = 'secret'

/** A class in the owner's words: its name, what it covers, and how a sentence about it starts. */
export interface ClassWords {
  name: string
  covers: string | null
  subject: string
}

const CLASS_WORDS: Partial<Record<string, ClassWords>> = {
  general: { name: 'General', covers: 'Lights, lists and the like', subject: 'General data' },
  activity: { name: 'Activity', covers: 'Whether you are home or away', subject: 'Activity data' },
  health: { name: 'Health', covers: 'Body, sleep, food and habits', subject: 'Health data' },
  finance: {
    name: 'Money',
    covers: 'Your accounts, balances and spending',
    subject: 'Data about your money',
  },
  media: { name: 'Media', covers: 'Photos and clips', subject: 'Photos and clips' },
}

/** A destination in the owner's words: its column's name, and how a sentence names it. */
export interface DestinationWords {
  name: string
  to: string
}

const DESTINATION_WORDS: Partial<Record<string, DestinationWords>> = {
  ai: { name: "Silas's AI", to: "Silas's AI" },
  telegram: { name: 'Telegram', to: 'Telegram' },
  exports: { name: 'Export folders', to: 'your export folders' },
}

/** A name core sends that this page has no words for yet, as plain as it can be. */
const plainName = (id: string): string => {
  const spaced = id.replace(/[-_.]+/g, ' ').trim()
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

export function classWords(id: string): ClassWords {
  const known = Object.hasOwn(CLASS_WORDS, id) ? CLASS_WORDS[id] : undefined
  if (known !== undefined) return known
  const name = plainName(id)
  return { name, covers: null, subject: `${name} data` }
}

export function destinationWords(id: string): DestinationWords {
  const known = Object.hasOwn(DESTINATION_WORDS, id) ? DESTINATION_WORDS[id] : undefined
  if (known !== undefined) return known
  const name = plainName(id)
  return { name, to: name }
}

/**
 * What turning a cell on starts, as the question says it: "Health data will go to Telegram again."
 * "Again" only where it goes there as the hub ships; media to the AI never did.
 */
export function allowSentence(cls: string, dest: string, byDefault: boolean): string {
  const again = byDefault ? ' again' : ''
  return `${classWords(cls).subject} will go to ${destinationWords(dest).to}${again}.`
}

/** A refused change in words: core's own message, or a plain line when it sent none. */
export function consentRefusal(err: CoreError): string {
  return err.message === `Something went wrong (${err.code}).`
    ? "That change wasn't saved. Try again."
    : readFailure(err)
}

interface Cell {
  cls: string
  dest: string
}

interface Change {
  class: string
  destination: string
  allowed: boolean
  confirm?: true
}

export function ConsentCard() {
  const consent = useCoreGet(CONSENT, ConsentView)
  // A core from before consent has no grid to show.
  if (consent.error?.status === 404) return null
  return (
    <Card title="Where your data may go">
      {consent.data === undefined ? (
        <LoadLine read={consent} />
      ) : (
        <ConsentGrid view={consent.data} />
      )}
    </Card>
  )
}

function ConsentGrid({ view }: { view: ConsentView }) {
  const client = useCore()
  const queryClient = useQueryClient()
  /** The cell the owner is turning on, while the page asks first. */
  const [asking, setAsking] = useState<Cell | null>(null)
  const save = useMutation<ConsentView, CoreError, Change>({
    mutationFn: (body) => client.request('PATCH', CONSENT, ConsentView, { body }),
    onSuccess: (saved) => {
      setAsking(null)
      queryClient.setQueryData(coreKey(CONSENT), saved)
      // The Silas page shows the tools Claude is offered, which the AI column decides.
      void queryClient.invalidateQueries({ queryKey: coreKey('/v1/assistant') })
    },
  })
  const classes = view.classes.filter((c) => c !== SECRET)
  const isOn = (cls: string, dest: string) => view.grid[cls]?.[dest] ?? false
  const byDefault = (cls: string, dest: string) => view.defaults[cls]?.[dest] ?? isOn(cls, dest)
  const flip = (cell: Cell, on: boolean) => {
    if (!save.isPending) save.reset()
    if (on) {
      setAsking(cell)
      return
    }
    setAsking(null)
    save.mutate({ class: cell.cls, destination: cell.dest, allowed: false })
  }
  return (
    <div className={styles.form}>
      <p className={styles.hint}>
        Switch one off to keep that kind of data from going there. Switching one on asks first.
      </p>
      <div className={own.scroll}>
        <table className={own.grid}>
          <thead>
            <tr>
              <th scope="col">
                <span className={styles.hidden}>Data</span>
              </th>
              {view.destinations.map((dest) => (
                <th key={dest} scope="col">
                  {destinationWords(dest).name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {classes.map((cls) => {
              const words = classWords(cls)
              return (
                <tr key={cls}>
                  <RowHead name={words.name} covers={words.covers} />
                  {view.destinations.map((dest) => {
                    const on = isOn(cls, dest)
                    const changed = on !== byDefault(cls, dest)
                    const here = asking?.cls === cls && asking.dest === dest
                    return (
                      <td key={dest} className={own.cell} data-asking={here || undefined}>
                        <Toggle
                          label={`${words.name} to ${destinationWords(dest).to}`}
                          checked={on}
                          disabled={save.isPending}
                          onChange={(next) => {
                            flip({ cls, dest }, next)
                          }}
                        />
                        {changed ? (
                          <span
                            className={own.changed}
                            role="img"
                            aria-label="Changed from the default"
                            title={`Changed from the default, which is ${on ? 'off' : 'on'}`}
                          />
                        ) : (
                          <span className={own.slot} aria-hidden />
                        )}
                      </td>
                    )
                  })}
                </tr>
              )
            })}
            <tr className={own.fixed}>
              <RowHead name="Secrets" covers="Keys, tokens and sign-ins" />
              <td colSpan={Math.max(1, view.destinations.length)}>Never, anywhere</td>
            </tr>
          </tbody>
        </table>
      </div>
      {asking !== null && (
        <div className={styles.form} role="alertdialog" aria-labelledby="wb-consent-ask">
          <p id="wb-consent-ask" className={own.ask}>
            {allowSentence(asking.cls, asking.dest, byDefault(asking.cls, asking.dest))}
          </p>
          <div className={styles.actions}>
            <Button
              disabled={save.isPending}
              onClick={() => {
                save.mutate({
                  class: asking.cls,
                  destination: asking.dest,
                  allowed: true,
                  confirm: true,
                })
              }}
            >
              Allow
            </Button>
            <Button
              onClick={() => {
                setAsking(null)
              }}
            >
              Keep it off
            </Button>
          </div>
        </div>
      )}
      {save.error !== null && (
        <p className={styles.error} role="alert">
          {consentRefusal(save.error)}
        </p>
      )}
    </div>
  )
}

function RowHead({ name, covers }: { name: string; covers: string | null }) {
  return (
    <th scope="row">
      <span className={own.name}>{name}</span>
      {covers !== null && <span className={own.covers}>{covers}</span>}
    </th>
  )
}
