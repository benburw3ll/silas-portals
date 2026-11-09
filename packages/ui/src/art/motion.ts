// Whether the art may move (#394, #163's budget): never under reduced motion, while the page is
// hidden (WebView2 reports a covered, minimised or locked window as hidden) or on battery. When it
// may not, every art slot draws its still.
import { useEffect, useState } from 'react'

const REDUCED = '(prefers-reduced-motion: reduce)'

interface BatteryLike extends EventTarget {
  charging: boolean
}
type WithBattery = Navigator & { getBattery?: () => Promise<BatteryLike> }

const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden'

export function useArtMotion(): boolean {
  const [reduced, setReduced] = useState(() => matchMedia(REDUCED).matches)
  const [shown, setShown] = useState(visible)
  const [onBattery, setOnBattery] = useState(false)
  useEffect(() => {
    const query = matchMedia(REDUCED)
    const onQuery = () => {
      setReduced(query.matches)
    }
    const onVisibility = () => {
      setShown(visible())
    }
    query.addEventListener('change', onQuery)
    document.addEventListener('visibilitychange', onVisibility)
    let battery: BatteryLike | null = null
    let gone = false
    const onCharging = () => {
      if (battery !== null) setOnBattery(!battery.charging)
    }
    // Chromium (WebView2) has the Battery Status API; elsewhere it counts as plugged in.
    ;(navigator as WithBattery)
      .getBattery?.()
      .then((b) => {
        if (gone) return
        battery = b
        onCharging()
        b.addEventListener('chargingchange', onCharging)
      })
      .catch(() => undefined)
    return () => {
      gone = true
      query.removeEventListener('change', onQuery)
      document.removeEventListener('visibilitychange', onVisibility)
      battery?.removeEventListener('chargingchange', onCharging)
    }
  }, [])
  return !reduced && shown && !onBattery
}
