import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { ADMIN } from '../../auth/scopes.ts'
import {
  FindingError,
  MAX_CAPTURE_BYTES,
  type Finding,
  type FindingsStore,
} from '../../findings/store.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

/** The largest POST body: an 8 MB capture in base64 and the text, with room for JSON's escapes. */
export const MAX_FINDING_BODY = Math.ceil(MAX_CAPTURE_BYTES / 3) * 4 + 64 * 1024

const Body = z.strictObject({
  text: z.string(),
  // A base64 PNG, checked as base64 here (its length by the body limit), as a PNG of at most
  // 8 MB by the store. Empty is none.
  capture: z
    .string()
    .regex(/^[A-Za-z0-9+/]*={0,2}$/)
    .nullable()
    .optional(),
})

const ID = /^[1-9]\d{0,14}$/

/** A finding as the hub lists it: never the image, only whether it has one. */
export const findingView = (f: Finding) => ({
  id: f.id,
  text: f.text,
  source: f.source,
  createdAt: f.createdAt,
  hasCapture: f.capture !== null,
})

/**
 * /v1/findings (admins only, #505): the shell's POST from the finding box, with its capture as
 * base64; the list, newest first, without the images; one capture as a PNG; and a delete of the
 * row and its capture. The body limit refuses a body whose Content-Length is over it before any of
 * it is read, and a chunked one as soon as it passes the limit; the token and admin checks come
 * first.
 */
export function findingRoutes(store: FindingsStore): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()
  r.use(requireScope(ADMIN))

  r.post(
    '/',
    bodyLimit({
      maxSize: MAX_FINDING_BODY,
      onError: (c) => c.json({ error: 'too_large', message: 'The capture is over 8 MB.' }, 413),
    }),
    async (c) => {
      const body = Body.safeParse(await c.req.json().catch(() => null))
      if (!body.success) return c.json({ error: 'invalid_request', issues: body.error.issues }, 400)
      const capture = body.data.capture ?? ''
      try {
        const saved = await store.add({
          text: body.data.text,
          source: 'hotkey',
          capture: capture === '' ? null : Buffer.from(capture, 'base64'),
        })
        return c.json({ finding: findingView(saved) }, 201)
      } catch (err) {
        if (err instanceof FindingError) {
          return c.json({ error: 'invalid_request', message: err.message }, 400)
        }
        throw err
      }
    },
  )

  r.get('/', (c) => c.json({ findings: store.list().map(findingView) }))

  r.get('/:id/capture', async (c) => {
    const id = c.req.param('id')
    const data = ID.test(id) ? await store.capture(Number(id)) : null
    if (data === null) return c.json({ error: 'not_found' }, 404)
    return c.body(new Uint8Array(data), 200, {
      'content-type': 'image/png',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    })
  })

  r.delete('/:id', async (c) => {
    const id = c.req.param('id')
    if (!ID.test(id) || !(await store.delete(Number(id)))) {
      return c.json({ error: 'not_found' }, 404)
    }
    return c.json({ deleted: true })
  })

  return r
}
