// #212 (ADR-0028): a voice note becomes text through core's AI service, is shown back, and is
// answered as if it had been typed. The fake Telegram client and the fake transcriber, which
// answers a note's bytes as its text; nothing reaches Telegram, Groq or Claude.
import { defineCommand, defineManifest, definePlugin, SDK_API_VERSION } from '@silas/sdk'
import { beforeEach, describe, expect, it } from 'vitest'
import { CapsStore } from '../src/ai/caps.ts'
import { groqWhisperUsd } from '../src/ai/pricing.ts'
import { SPOKEN_LINE } from '../src/assistant/prompt.ts'
import { ConfirmService } from '../src/confirm/service.ts'
import { aiUsage } from '../src/db/schema/core.ts'
import type { TgVoice } from '../src/telegram/client.ts'
import { PluginCommands } from '../src/telegram/commands.ts'
import { TelegramDispatch } from '../src/telegram/dispatch.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import { VOICE_FAILED_LINE, VOICE_SETUP_LINE, voiceTooLongLine } from '../src/telegram/voice.ts'
import { TranscribeRefused, TranscribeSentError } from '../src/ai/transcribe.ts'
import { startCore } from '../src/core.ts'
import { setVoice, showVoice } from '../src/ops/ai.ts'
import { silentLogger, tempHome, testApp, testConfig } from './helpers.ts'

const CHAT = 4242
const signal = () => new AbortController().signal

let tallied: string[] = []
beforeEach(() => {
  tallied = []
})

/** A synthetic portal that claims the exact word "tally". */
const tally = definePlugin({
  manifest: defineManifest({
    id: 'tally',
    name: 'Tally',
    version: '0.1.0',
    description: 'A test counter.',
    apiVersion: SDK_API_VERSION,
  }),
  commands: [
    defineCommand({
      command: 'tally',
      description: 'A test counter.',
      claim: (text) => (text.toLowerCase() === 'tally' ? 'one' : null),
      run: (arg) => {
        tallied.push(arg)
        return { text: 'Counted.' }
      },
    }),
  ],
})

async function setup(on = true) {
  const t = await testApp({ plugins: [tally], respond: () => ({ text: 'A synthetic answer.' }) })
  if (on) await t.voice.update({ transcriber: 'groq' })
  const client = new FakeTelegramClient()
  const log = silentLogger()
  const dispatch = new TelegramDispatch({
    client,
    assistant: t.assistant,
    log,
    commands: new PluginCommands(t.host, log),
    confirms: new ConfirmService({ db: t.db, client, log }),
  })
  let n = 0
  /** A note that "says" `words`, `seconds` long. */
  const say = (words: string, seconds = 12, caption = '') => {
    const id = `v${String(++n)}`
    client.files.set(id, { data: new TextEncoder().encode(words) })
    const voice: TgVoice = { file_id: id, duration: seconds, mime_type: 'audio/ogg' }
    return dispatch.voice(CHAT, { voice, caption }, signal())
  }
  const fetched = () => client.calls.filter((c) => c.method === 'getFile')
  return { t, client, dispatch, say, fetched }
}

describe('a voice note (#212)', () => {
  it('is answered as if it had been typed, its text shown first, and recorded in the ledger', async () => {
    const { t, client, say } = await setup()
    await say('Remind me to water the ferns.')
    expect(client.delivered.map((m) => m.text)).toEqual([
      '🎤 Remind me to water the ferns.',
      'A synthetic answer.',
    ])
    expect(client.delivered[0]?.disable_notification).toBe(true)
    const asked = JSON.stringify(t.fakeAi.requests.at(-1)?.messages.at(-1)?.content)
    expect(asked).toContain(SPOKEN_LINE)
    expect(asked).toContain('Remind me to water the ferns.')

    const rows = await t.db.orm.select().from(aiUsage)
    const voice = rows.find((r) => r.source === 'core:voice')
    expect(voice).toMatchObject({
      model: 'fake:whisper-large-v3-turbo',
      usd: groqWhisperUsd(12),
      stop: 'transcribed',
      estimated: false,
      feature: 'transcribe',
      inputTokens: 0,
      outputTokens: 0,
    })
    expect(t.fakeVoice.heard.map((a) => a.seconds)).toEqual([12])
  })

  it('reaches a claim without its last full stop, and is never a command', async () => {
    const { t, client, say } = await setup()
    await say('Tally.')
    expect(tallied).toEqual(['one'])
    expect(client.delivered.at(-1)?.text).toBe('Counted.')
    expect(t.fakeAi.requests).toHaveLength(0)

    // Spoken words that start with a slash go to Silas as words.
    await say('/reset everything')
    expect(t.fakeAi.requests).toHaveLength(1)
    expect(client.delivered.at(-1)?.text).toBe('A synthetic answer.')
  })

  it('over the length cap is declined with one line, before anything is fetched', async () => {
    const { t, client, say, fetched } = await setup()
    await say('a long ramble', 121)
    await t.voice.update({ maxSeconds: 90 })
    await say('a shorter ramble', 95)
    expect(client.delivered.map((m) => m.text)).toEqual([
      voiceTooLongLine(120),
      voiceTooLongLine(90),
    ])
    expect(voiceTooLongLine(90)).toContain('up to 1 min 30 s.')
    expect(fetched()).toEqual([])
    expect(t.fakeVoice.heard).toEqual([])
  })

  it('while voice notes are off: the setup line, or its caption alone, and nothing fetched', async () => {
    const { t, client, say, fetched } = await setup(false)
    await say('unheard')
    await say('unheard', 12, 'what time is it')
    expect(client.delivered.map((m) => m.text)).toEqual([VOICE_SETUP_LINE, 'A synthetic answer.'])
    expect(JSON.stringify(t.fakeAi.requests.at(-1)?.messages)).toContain('what time is it')
    expect(fetched()).toEqual([])
  })

  it('is refused by the AI caps before any audio is sent', async () => {
    const { t, client, say } = await setup()
    await new CapsStore(t.db).update({ callerDailyUsd: 0 })
    await say('Remind me to water the ferns.')
    // In plain words, with what still works: no figure, no caller (#1439).
    expect(client.delivered.map((m) => m.text)).toEqual([
      "⛔ Today's AI budget is used up; it starts again at midnight. Quick logs and /day still work.",
    ])
    expect(t.fakeVoice.heard).toEqual([])
    expect(t.fakeAi.requests).toHaveLength(0)
  })

  it('costs nothing when refused, and is recorded as estimated once the audio may have arrived', async () => {
    const { t, client, say } = await setup()
    t.fakeVoice.failNext = new TranscribeRefused(401)
    await say('first')
    t.fakeVoice.failNext = new TranscribeSentError(new Error('the connection dropped'))
    await say('second')
    expect(client.delivered.map((m) => m.text)).toEqual([VOICE_FAILED_LINE, VOICE_FAILED_LINE])
    const rows = await t.db.orm.select().from(aiUsage)
    expect(rows.map((r) => [r.source, r.stop, r.estimated])).toEqual([
      ['core:voice', 'failed', true],
    ])
  })

  it('is the owner’s to turn on: groq needs its key stored, unless the fake answers', async () => {
    const home = await tempHome()
    try {
      const core = await startCore(testConfig(home.home), { stdout: false, plugins: [] })
      await core.stop('test')
      const real = testConfig(home.home, { aiClient: 'anthropic' })
      await expect(setVoice(real, ['transcriber=groq'])).rejects.toThrow(
        /No "groq.(dev-)?api-key" key is stored/,
      )
      await expect(setVoice(real, ['max-seconds=301'])).rejects.toThrow(/maxSeconds/)
      await expect(setVoice(real, ['volume=11'])).rejects.toThrow(/isn't a voice change/)
      const fake = testConfig(home.home, { aiClient: 'fake' })
      const { after } = await setVoice(fake, ['transcriber=groq', 'language=en', 'max-seconds=60'])
      expect(after).toEqual({ transcriber: 'groq', language: 'en', maxSeconds: 60 })
      expect((await showVoice(fake)).settings).toEqual(after)
    } finally {
      await home.cleanup()
    }
  })

  it('cut off by a crash is reported without a Run again button', async () => {
    const { client, dispatch } = await setup()
    await dispatch.cutOff(CHAT, { voice: true }, [], 7)
    const report = client.delivered.at(-1)
    expect(report?.text).toBe(
      '⚠️ I was stopped while answering a voice note. My answer may or may not have reached ' +
        'you. Nothing ran before that, so nothing was changed.\nSend it again to run it.',
    )
    expect(report?.reply_markup).toBeUndefined()
  })
})
