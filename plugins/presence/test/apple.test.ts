// The Apple sign-ins for Find My (#1374, ADR-0084): a code after the password, only the session
// kept, an attempt that ends after 10 minutes, a session Apple refuses deleted, and nothing of the
// sign-in in a log line, an error or an answer. The fake helper only; no Apple call.
import { describe, expect, it } from 'vitest'
import {
  appleDevices,
  appleSignIn,
  appleSignOut,
  findMy,
  setPaused,
  status,
  type AppleAccount,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { AppleSignIns, REAUTH_STEPS, SESSION_SECRETS } from '../server/apple/sign-in.ts'
import plugin, { DEVICES_SECRET } from '../server/index.ts'
import { settings } from '../server/schema.ts'
import { FAKE_CODE } from './fake-helper.ts'
import { home, minutes, T0 } from './home.ts'

// Made up, and put together at run time so no scanner takes them for real ones.
const APPLE_ID = ['someone', 'example.com'].join('@')
const PASSWORD = ['not', 'a', 'real', 'one'].join('-')
const WRONG_CODE = String(123_456)

/** The first step with the Apple ID and password; with a code, the code step alone. */
const signIn = (
  h: ReturnType<typeof home>,
  code?: string,
  now = T0,
  account: AppleAccount = 'phone',
) =>
  h.call(
    appleSignIn,
    code === undefined ? { account, appleId: APPLE_ID, password: PASSWORD } : { account, code },
    now,
  )

describe('the Apple sign-ins', () => {
  it('answers code_needed, then signed_in with the code, and keeps only the session', async () => {
    const h = home()
    expect(await signIn(h)).toEqual({ status: 'code_needed', sentTo: 'device' })
    expect(h.stored.has(SESSION_SECRETS.phone)).toBe(false)
    // Two wrong codes keep the attempt: the right one still works.
    const badCode = { status: 'failed', reason: 'bad_code' }
    expect(await signIn(h, WRONG_CODE, minutes(1))).toEqual(badCode)
    expect(await signIn(h, WRONG_CODE, minutes(1))).toEqual(badCode)
    expect(await signIn(h, FAKE_CODE, minutes(2))).toEqual({ status: 'signed_in' })
    expect([...h.stored.keys()].sort()).toEqual([DEVICES_SECRET, SESSION_SECRETS.phone].sort())
    expect(h.stored.get(SESSION_SECRETS.phone)).toMatch(/^fake-phone-session-/)
    const rows = JSON.stringify(await h.db.select().from(settings))
    for (const value of [APPLE_ID, PASSWORD, FAKE_CODE, 'fake-']) expect(rows).not.toContain(value)
    expect((await h.call(status, {})).apple).toEqual({ phone: 'signed_in', items: 'off' })
    // Signing out stops the helper, so no copy of the session stays in its memory.
    expect((await h.call(appleSignOut, { account: 'phone' })).apple.phone).toBe('off')
    expect(h.stored.has(SESSION_SECRETS.phone)).toBe(false)
    expect(h.helper.count('stop')).toBe(1)
  })

  it('wants the Apple ID and password on the first step, and stops no sign-in that waits', async () => {
    const h = home()
    await expect(
      h.call(appleSignIn, { account: 'phone', appleId: APPLE_ID }),
    ).rejects.toMatchObject({ code: 'invalid_input', status: 400 })
    expect(h.helper.count('signIn')).toBe(0)
    // A sign-out while the other account waits for its code stops the helper only after it.
    await signIn(h, undefined, T0, 'items')
    await h.call(appleSignOut, { account: 'phone' })
    expect(h.helper.count('stop')).toBe(0)
    expect(await signIn(h, FAKE_CODE, minutes(1), 'items')).toEqual({ status: 'signed_in' })
    expect(h.helper.count('stop')).toBe(1)
  })

  it('asks the helper nothing while paused: no sign-in step and no version for findMy', async () => {
    const h = home()
    await h.call(setPaused, { paused: true })
    const paused = { code: 'paused', status: 409 }
    await expect(signIn(h)).rejects.toMatchObject(paused)
    await expect(signIn(h, FAKE_CODE)).rejects.toMatchObject(paused)
    expect(await h.call(findMy, {})).toMatchObject({
      helper: true,
      phone: { canSignIn: false },
      items: { canSignIn: false },
    })
    expect(h.helper.calls.filter((c) => c.op !== 'stop')).toEqual([])
  })

  it('refuses a code sent more than 10 minutes after its attempt', async () => {
    const h = home()
    await signIn(h)
    const late = new Date(minutes(10).getTime() + 1_000)
    expect(await signIn(h, FAKE_CODE, late)).toEqual({ status: 'failed', reason: 'expired' })
    expect(h.helper.count('submitCode')).toBe(0)
    expect(h.stored.has(SESSION_SECRETS.phone)).toBe(false)
  })

  it('ends the attempt at the third refused code, as the helper does', async () => {
    const h = home()
    await signIn(h)
    const reasons: (string | undefined)[] = []
    for (const code of [WRONG_CODE, WRONG_CODE, WRONG_CODE, FAKE_CODE]) {
      reasons.push(((await signIn(h, code, minutes(1))) as { reason?: string }).reason)
    }
    expect(reasons).toEqual(['bad_code', 'bad_code', 'expired', 'expired'])
    expect(h.helper.count('submitCode')).toBe(3)
    expect(h.stored.has(SESSION_SECRETS.phone)).toBe(false)
  })

  it('ends the attempt when the helper no longer holds it', async () => {
    const h = home()
    await signIn(h)
    h.helper.forget()
    expect(await signIn(h, FAKE_CODE, minutes(1))).toEqual({ status: 'failed', reason: 'expired' })
    expect(await signIn(h, FAKE_CODE, minutes(1))).toEqual({ status: 'failed', reason: 'expired' })
    expect(h.helper.count('submitCode')).toBe(1)
  })

  it('deletes a session Apple refuses, and asks the owner to sign in again', async () => {
    const h = home()
    h.helper.needsCode = false
    expect(await signIn(h)).toEqual({ status: 'signed_in' })
    expect(await h.statusOf()).toEqual({ state: 'ready' })
    h.helper.fail = 'apple-refused'
    const later = new AppleSignIns(h.helper)
    await expect(
      later.useSession(h.at(minutes(1)), 'phone', (session) =>
        h.helper.devices({ session, deviceId: null }),
      ),
    ).rejects.toMatchObject({ kind: 'apple-refused' })
    expect(h.stored.has(SESSION_SECRETS.phone)).toBe(false)
    expect((await h.call(status, {})).apple.phone).toBe('reauth_needed')
    expect(await h.statusOf()).toEqual({ state: 'needs-setup', step: REAUTH_STEPS.phone })
    // Signing in again clears it; a pause stops the helper.
    h.helper.fail = null
    expect(await signIn(h, undefined, minutes(2))).toEqual({ status: 'signed_in' })
    expect(await h.statusOf()).toEqual({ state: 'ready' })
    await h.call(setPaused, { paused: true })
    expect(h.helper.count('stop')).toBe(1)
  })

  it('lets no Apple ID, password, code or session reach a log line, an error or an answer', async () => {
    const h = home()
    const answers: unknown[] = []
    const errors: string[] = []
    // No helper, then a sign-in the pinned library can't do: nothing is sent.
    h.helper.fail = 'missing'
    answers.push(await signIn(h))
    h.helper.fail = null
    h.helper.canSignIn.items = false
    answers.push(
      await h.call(appleSignIn, { account: 'items', appleId: APPLE_ID, password: PASSWORD }),
    )
    // A wrong password, a wrong code, the right one, then a session Apple refuses.
    h.helper.fail = 'apple-refused'
    answers.push(await signIn(h))
    h.helper.fail = null
    answers.push(await signIn(h), await signIn(h, WRONG_CODE), await signIn(h, FAKE_CODE))
    h.helper.fail = 'apple-refused'
    try {
      await new AppleSignIns(h.helper).useSession(h.at(T0), 'phone', (session) =>
        h.helper.devices({ session, deviceId: null }),
      )
    } catch (err) {
      errors.push(String(err), JSON.stringify(err))
    }
    h.helper.fail = 'timeout'
    answers.push(await signIn(h))
    answers.push(await h.call(status, {}), await h.statusOf())
    expect(answers.map((a) => (a as { reason?: string }).reason).slice(0, 6)).toEqual([
      'no_helper',
      'unsupported',
      'refused',
      undefined,
      'bad_code',
      undefined,
    ])
    expect(h.helper.calls.filter((c) => c.op === 'signIn' && c.account === 'items')).toEqual([])
    const everything = JSON.stringify([answers, errors, h.lines, h.emitted])
    expect(h.lines.length).toBeGreaterThan(4)
    expect(errors).toHaveLength(2)
    for (const value of [APPLE_ID, PASSWORD, FAKE_CODE, WRONG_CODE, 'fake-', ...h.helper.seen]) {
      expect(everything).not.toContain(value)
    }
  })

  it('keeps the Apple actions to the owner: no Silas tool, automation or other caller', () => {
    for (const action of [appleSignIn, appleSignOut, appleDevices, findMy]) {
      expect(action.tool, action.name).toBe(false)
      expect(action.automatable, action.name).toBe(false)
      expect(manifest.master?.may?.[action.name], action.name).toBe('never')
      expect(plugin.actions.map((a) => a.contract.name)).toContain(action.name)
    }
  })
})
