// A stand-in transcriber (ADR-0028), used by tests and by dev runs (SILAS_AI_CLIENT=fake) once
// the voice setting is on, so neither ever sends audio anywhere. It reads the audio's bytes as
// UTF-8 and answers them as the text, so a test says what a note "says". It uses Groq's price,
// so the reservation and the ledger row are what a real note gives. It keeps no audio.
import { setImmediate } from 'node:timers/promises'
import { groqWhisperUsd } from './pricing.ts'
import { TranscribeSentError, type Transcriber, type VoiceAudio } from './transcribe.ts'

/** What the fake noted of a note it was given: never the audio. */
export interface Heard {
  seconds: number
  bytes: number
  language?: string
}

export class FakeTranscriber implements Transcriber {
  readonly model = 'fake:whisper-large-v3-turbo'
  /** Every note it was given, in order: its length, size and language hint. */
  readonly heard: Heard[] = []
  /** What the next call throws instead of answering, once. */
  failNext: Error | null = null
  /** When set, a call waits for it (or for its signal) before answering. */
  gate: Promise<void> | null = null

  priceUsd(seconds: number): number {
    return groqWhisperUsd(seconds)
  }

  async transcribe(audio: VoiceAudio, signal: AbortSignal): Promise<{ text: string }> {
    // Ended before anything was "sent": not a charge.
    signal.throwIfAborted()
    this.heard.push({
      seconds: audio.seconds,
      bytes: audio.data.length,
      ...(audio.language === undefined ? {} : { language: audio.language }),
    })
    await setImmediate()
    const fail = this.failNext
    if (fail !== null) {
      this.failNext = null
      throw fail
    }
    if (this.gate !== null) {
      const gate = this.gate
      // Ended while it "listens": the audio has arrived, so it may be billed.
      await new Promise<void>((resolve, reject) => {
        gate.then(resolve, reject)
        signal.addEventListener(
          'abort',
          () => {
            reject(new TranscribeSentError(signal.reason))
          },
          { once: true },
        )
      })
    }
    return { text: new TextDecoder().decode(audio.data) }
  }
}
