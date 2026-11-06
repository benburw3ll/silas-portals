// Groq's Whisper as a Transcriber (ADR-0028): one multipart POST, no dependency. The key is read
// from the secret store on each call and goes only in the Authorization header. Only the audio,
// the model's name and the language hint leave the hub; the text that comes back is logged
// nowhere.
import { ActionError } from '@silas/sdk'
import { z } from 'zod'
import type { SecretStore } from '../secrets/store.ts'
import { neverConnected } from '../telegram/client.ts'
import { groqWhisperUsd } from './pricing.ts'
import {
  TranscribeRefused,
  TranscribeSentError,
  type Transcriber,
  type VoiceAudio,
} from './transcribe.ts'

const URL = 'https://api.groq.com/openai/v1/audio/transcriptions'
const MODEL = 'whisper-large-v3-turbo'

const Answer = z.object({ text: z.string() })

export function groqTranscriber(secrets: SecretStore, keyName: string): Transcriber {
  return {
    model: `groq:${MODEL}`,
    priceUsd: groqWhisperUsd,
    async transcribe(audio: VoiceAudio, signal: AbortSignal) {
      const key = await secrets.get(keyName)
      if (key === null) {
        throw new ActionError('voice_not_set_up', `No "${keyName}" key is stored.`, 503)
      }
      const form = new FormData()
      // A copy on its own ArrayBuffer, as Blob wants.
      form.append(
        'file',
        new Blob([new Uint8Array(audio.data)], { type: audio.mediaType }),
        'voice.ogg',
      )
      form.append('model', MODEL)
      form.append('response_format', 'json')
      form.append('temperature', '0')
      if (audio.language !== undefined) form.append('language', audio.language)
      // Ended before anything was sent: not a charge.
      signal.throwIfAborted()
      let res: Response
      try {
        res = await fetch(URL, {
          method: 'POST',
          headers: { authorization: `Bearer ${key}` },
          body: form,
          signal,
        })
      } catch (err) {
        // Never connected: nothing reached Groq. Anything else may have.
        if (!signal.aborted && neverConnected(err)) throw err
        throw new TranscribeSentError(err)
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined)
        throw new TranscribeRefused(res.status)
      }
      let body: unknown
      try {
        body = await res.json()
      } catch (err) {
        throw new TranscribeSentError(err)
      }
      const answer = Answer.safeParse(body)
      if (!answer.success) throw new TranscribeSentError(new Error('an answer with no text'))
      return { text: answer.data.text }
    },
  }
}
