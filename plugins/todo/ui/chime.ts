// The time's-up chime: one soft two-note sound with WebAudio, no file to load. Where there is no
// AudioContext (a test, a locked-down window) or the browser refuses it, it stays silent: the
// screen still says time's up.

const NOTES = [660, 880] as const
const GAP_S = 0.28
const RING_S = 0.9
const PEAK = 0.07

export function chime(): void {
  if (!('AudioContext' in globalThis)) return
  try {
    const ctx = new AudioContext()
    void ctx.resume().catch(() => undefined)
    const t0 = ctx.currentTime + 0.02
    NOTES.forEach((freq, i) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.value = freq
      const t = t0 + i * GAP_S
      gain.gain.setValueAtTime(0.0001, t)
      gain.gain.exponentialRampToValueAtTime(PEAK, t + 0.03)
      gain.gain.exponentialRampToValueAtTime(0.0001, t + RING_S)
      osc.connect(gain).connect(ctx.destination)
      osc.start(t)
      osc.stop(t + RING_S + 0.05)
    })
    setTimeout(
      () => {
        void ctx.close().catch(() => undefined)
      },
      (GAP_S * NOTES.length + RING_S + 0.5) * 1000,
    )
  } catch {
    // No sound: the card says time's up all the same.
  }
}
