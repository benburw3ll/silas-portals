// A stand-in transcriber (ADR-0028), used by tests and by dev runs (SILAS_AI_CLIENT=fake) once
// the voice setting is on, so neither ever sends audio anywhere. It reads the audio's bytes as
// UTF-8 and answers them as the text, so a test says what a note "says". It uses Groq's price,
// so the reservation and the ledger row are what a real note gives.
import { setImmediate } from 'node:timers/promises'
import { groqWhisperUsd } from './pricing.ts'
import type { Transcriber, VoiceAudio } from './transcribe.ts'

export class FakeTranscriber implements Transcriber {
  readonly model = 'fake:whisper-large-v3-turbo'
  /** Every audio it was given, in order. */
  readonly heard: VoiceAudio[] = []
  /** What the next call throws instead of answering, once. */
  failNext: Error | null = null
  /** When set, a call waits for it (or for its signal) before answering. */
  gate: Promise<void> | null = null

  priceUsd(seconds: number): number {
    return groqWhisperUsd(seconds)
  }

  async transcribe(audio: VoiceAudio, signal: AbortSignal): Promise<{ text: string }> {
    signal.throwIfAborted()
    this.heard.push(audio)
    await setImmediate()
    const fail = this.failNext
    if (fail !== null) {
      this.failNext = null
      throw fail
    }
    if (this.gate !== null) {
      const gate = this.gate
      await new Promise<void>((resolve, reject) => {
        gate.then(resolve, reject)
        signal.addEventListener(
          'abort',
          () => {
            reject(signal.reason as Error)
          },
          { once: true },
        )
      })
    }
    return { text: new TextDecoder().decode(audio.data) }
  }
}
