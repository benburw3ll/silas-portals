// "Judge me" with what came before (#942): the previous scores and the newest weekly read go in
// the request only when given. Synthetic data only: made-up scores, words and image bytes.
import type { AiRequest } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { judgePhotos } from '../server/judge.ts'

const answer = {
  scores: { shoulders_arms: 6, chest: 6, back_width: 5, midsection: 5, grooming: 7, overall: 6 },
  physique_notes: ['Synthetic note'],
  grooming: [],
  fashion: [],
  priorities: ['P1'],
  vs_inspiration: [],
}

async function judge(history: Partial<Parameters<typeof judgePhotos>[1]>) {
  const asked: AiRequest[] = []
  const { ctx } = fakeContext({
    json: (r) => {
      asked.push(r)
      return answer
    },
  })
  const photo = { type: 'image/jpeg' as const, data: new Uint8Array(randomBytes(32)) }
  await judgePhotos(ctx, { prompt: 'A synthetic prompt.', photos: [photo], refs: [], ...history })
  const req = asked[0]
  return { system: req?.system ?? '', messages: JSON.stringify(req?.messages) }
}

describe('Judge me with history', () => {
  it('tells the judge the previous scores and the newest read when given', async () => {
    const { system, messages } = await judge({
      previous: { date: '2026-03-01', scores: { Chest: 5.5, 'Shoulders/arms': 6, Unknown: 9 } },
      lastRead: { weekOf: '2026-03-09', summary: 'A synthetic read summary.' },
    })
    expect(messages).toContain(
      'My last judged check-in, of 2026-03-01, scored: Shoulders/arms 6, Chest 5.5.',
    )
    expect(messages).toContain(
      'The newest weekly read of my progress photos (week of 2026-03-09) said: A synthetic read summary.',
    )
    expect(system).toContain('what changed since then')
  })

  it('says nothing of before when nothing is given', async () => {
    for (const history of [{}, { previous: null, lastRead: null }]) {
      const { system, messages } = await judge(history)
      expect(messages).not.toContain('For comparison')
      expect(system).not.toContain('what changed since then')
    }
  })
})
