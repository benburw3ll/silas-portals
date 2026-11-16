// The finding box (#505): one line, taking the focus. Enter hands the line to the shell, which
// saves it with the capture it took before the box opened and closes the box; Escape discards
// both. The box has no core token and no other way out: the shell's one command for it is
// `finding_save`, and it asks to close through its title alone.
import { useState, type KeyboardEvent } from 'react'
import styles from './FindingBox.module.css'

export const MAX_FINDING_CHARS = 2000

/** What the page asks of its window: save the line (the shell closes the box), or close it. */
export interface FindingShell {
  save(text: string): Promise<void>
  close(): void
}

export function FindingBox({ shell }: { shell: FindingShell }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      shell.close()
      return
    }
    if (e.key !== 'Enter' || busy) return
    e.preventDefault()
    const line = text.trim()
    if (line === '') return
    setBusy(true)
    setError(null)
    shell.save(line).then(
      () => {
        setBusy(false)
      },
      (err: unknown) => {
        // The box stays with its words, so nothing typed is lost; the shell says why (its
        // command answers with a line of text).
        setBusy(false)
        setError(
          typeof err === 'string'
            ? err
            : err instanceof Error
              ? err.message
              : 'The shell could not save it.',
        )
      },
    )
  }

  return (
    <div className={styles.box}>
      <input
        className={styles.field}
        aria-label="Save a finding"
        placeholder="What did you notice? Enter saves, Escape discards."
        value={text}
        maxLength={MAX_FINDING_CHARS}
        spellCheck
        autoFocus
        disabled={busy}
        onChange={(e) => {
          setText(e.currentTarget.value)
        }}
        onKeyDown={onKey}
      />
      {error !== null && (
        <p className={styles.error} role="alert">
          Not saved: {error}
        </p>
      )}
    </div>
  )
}
