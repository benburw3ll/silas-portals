// The arrival cue (#390): a portal new to the scene gets one short cue on its collection tile, and
// no place in the belt or a slot. The ids the page has seen are the one thing it keeps locally.
import { useCallback, useEffect, useState } from 'react'

export const KNOWN_KEY = 'silas.scene.known'

/**
 * The portals new to this scene since it last ran. The first run learns every portal quietly;
 * after that each new id is an arrival until the collection has shown it once (`seen`).
 */
export function useArrivals(ids: readonly string[], loaded: boolean) {
  // What the page knew when it started: null on its first run, or when storage can't be read.
  const [known] = useState<readonly string[] | null>(() => {
    try {
      const raw = localStorage.getItem(KNOWN_KEY)
      const parsed: unknown = raw === null ? null : JSON.parse(raw)
      return Array.isArray(parsed) ? parsed.filter((v) => typeof v === 'string') : null
    } catch {
      return null
    }
  })
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set())
  const key = ids.join('\n')
  useEffect(() => {
    if (loaded && known === null && key !== '') keep(key.split('\n'))
  }, [key, loaded, known])
  const arrived = new Set(
    loaded && known !== null ? ids.filter((id) => !known.includes(id) && !shown.has(id)) : [],
  )
  const arrivedKey = [...arrived].join('\n')
  const seen = useCallback(() => {
    if (arrivedKey === '') return
    const now = arrivedKey.split('\n')
    keep([...(known ?? []), ...shown, ...now])
    setShown((prev) => new Set([...prev, ...now]))
  }, [arrivedKey, known, shown])
  return { arrived, seen }
}

function keep(ids: readonly string[]) {
  try {
    localStorage.setItem(KNOWN_KEY, JSON.stringify([...new Set(ids)]))
  } catch {
    // Not kept: the cue may show again next time, which is harmless.
  }
}
