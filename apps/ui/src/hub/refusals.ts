// Each field's refused saves, for the pages that save a field when it loses focus (Alerts, the
// nudges, a portal's goals). A field keyed with its own count starts over from the saved value
// after core refuses it; the page's other fields keep their keys, so a field the owner is typing
// in keeps its text and its focus.
import { useState } from 'react'

export interface Refusals {
  /** The field's count of refusals, for its key. */
  tries: (field: string) => string
  /** Core refused a save of these fields. */
  refused: (...fields: string[]) => void
}

export function useRefusals(): Refusals {
  const [failed, setFailed] = useState<Readonly<Record<string, number>>>({})
  return {
    tries: (field) => String(failed[field] ?? 0),
    refused: (...fields) => {
      setFailed((f) => ({
        ...f,
        ...Object.fromEntries(fields.map((k) => [k, (f[k] ?? 0) + 1])),
      }))
    },
  }
}
