// @vitest-environment jsdom
// The body's Apple card (#1374, #1375): the sign-in's two steps, the phone picked from the
// devices Apple lists on the owner's press, the minutes, and the lines for a build with no
// helper and a sign-in that waits on a fix. Invented values only: Account A, Device A, Device B.
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { appleDevices, appleSignIn, setSettings, status } from '../contract.ts'
import { coreOf, findMyOf, show, statusOf } from './find-my-body.tsx'

afterEach(() => {
  cleanup()
})

const APPLE_ID = 'Account A'
// Made up, and assembled here so no line holds a password.
const PASSWORD = ['made', 'up', 'words'].join('-')

type Answer =
  | { status: 'code_needed'; sentTo: 'device' | 'sms' }
  | { status: 'failed'; reason: 'bad_code' | 'expired' | 'no_answer' | 'refused' }
  | { status: 'signed_in' }

/** A core whose sign-in answers in turn, signing the phone in on `signed_in`. */
function signingCore(answers: (Answer | Promise<Answer>)[]) {
  let fm = findMyOf()
  const core = coreOf(() => fm).handle(appleSignIn, async () => {
    const next = answers.shift()
    if (next === undefined) throw new Error('asked once too often')
    const answer = await next
    if (answer.status === 'signed_in') fm = findMyOf({ phone: { state: 'signed_in' } })
    return answer
  })
  return core
}

const signIns = (core: ReturnType<typeof signingCore>) =>
  core.calls.filter((c) => c.action === appleSignIn.name).map((c) => c.input)

/** Opens the phone's sign-in and sends the first step. */
async function firstStep(phone: HTMLElement) {
  fireEvent.change(within(phone).getByLabelText('Apple ID'), { target: { value: APPLE_ID } })
  fireEvent.change(within(phone).getByLabelText('Password'), { target: { value: PASSWORD } })
  fireEvent.click(within(phone).getByRole('button', { name: 'Sign in' }))
  await waitFor(() => {
    expect(within(phone).queryByRole('status')).toBeNull()
  })
}

const sendCode = (phone: HTMLElement, code: string) => {
  fireEvent.change(within(phone).getByLabelText('Code'), { target: { value: code } })
  fireEvent.click(within(phone).getByRole('button', { name: 'Send the code' }))
}

describe('the Apple card', () => {
  it('signs in with the Apple ID and password, then the code alone, and keeps neither', async () => {
    // The first answer waits until the test lets it go, as Apple can for minutes.
    let answerFirst: (answer: Answer) => void = () => undefined
    const first = new Promise<Answer>((resolve) => {
      answerFirst = resolve
    })
    const core = signingCore([
      first,
      { status: 'failed', reason: 'bad_code' },
      { status: 'failed', reason: 'no_answer' },
      { status: 'signed_in' },
    ])
    show(core)
    const phone = await screen.findByTestId('presence-apple-phone')
    fireEvent.click(within(phone).getByRole('button', { name: 'Sign in' }))
    const password = within(phone).getByLabelText<HTMLInputElement>('Password')
    expect(password.type).toBe('password')
    expect(password.getAttribute('autocomplete')).toBe('off')
    fireEvent.change(within(phone).getByLabelText('Apple ID'), { target: { value: APPLE_ID } })
    fireEvent.change(password, { target: { value: PASSWORD } })
    fireEvent.click(within(phone).getByRole('button', { name: 'Sign in' }))
    // While Apple is asked, the step says it can take a while and nothing can be pressed.
    expect((await within(phone).findByRole('status')).textContent).toMatch(/couple of minutes/)
    expect(
      within(phone).getByRole<HTMLButtonElement>('button', { name: /^Asking Apple/ }).disabled,
    ).toBe(true)
    expect(within(phone).getByRole<HTMLButtonElement>('button', { name: 'Cancel' }).disabled).toBe(
      true,
    )
    answerFirst({ status: 'code_needed', sentTo: 'sms' })
    // The code step says where Apple sent it; a wrong code, or no answer, keeps the step.
    await within(phone).findByText(/Apple sent a six-digit code by text\./)
    sendCode(phone, '111111')
    await within(phone).findByText(/That code wasn't right/)
    sendCode(phone, '222222')
    await within(phone).findByText(/Apple didn't answer\. Try again/)
    sendCode(phone, '333333')
    await within(phone).findByText('Signed in')
    // The code step carries the code alone: no password and no Apple ID.
    expect(signIns(core)).toEqual([
      { account: 'phone', appleId: APPLE_ID, password: PASSWORD },
      { account: 'phone', code: '111111' },
      { account: 'phone', code: '222222' },
      { account: 'phone', code: '333333' },
    ])
    expect(within(phone).queryByLabelText('Password')).toBeNull()
    expect(document.body.innerHTML).not.toContain(APPLE_ID)
    expect(document.body.innerHTML).not.toContain(PASSWORD)
  })

  it('empties the password with the first answer, and starts over when the sign-in ended', async () => {
    const core = signingCore([
      { status: 'failed', reason: 'refused' },
      { status: 'code_needed', sentTo: 'device' },
      { status: 'failed', reason: 'expired' },
    ])
    show(core)
    const phone = await screen.findByTestId('presence-apple-phone')
    fireEvent.click(within(phone).getByRole('button', { name: 'Sign in' }))
    await firstStep(phone)
    await within(phone).findByText(/Apple refused that Apple ID or password/)
    expect(within(phone).getByLabelText<HTMLInputElement>('Password').value).toBe('')
    await firstStep(phone)
    await within(phone).findByText(/Apple sent a six-digit code to your devices\./)
    fireEvent.change(within(phone).getByLabelText('Code'), { target: { value: '333333' } })
    fireEvent.click(within(phone).getByRole('button', { name: 'Send the code' }))
    // That sign-in is over: back to the Apple ID and password, both empty, with the reason.
    await within(phone).findByText(/That sign-in ended/)
    expect(within(phone).getByLabelText<HTMLInputElement>('Apple ID').value).toBe('')
    expect(within(phone).getByLabelText<HTMLInputElement>('Password').value).toBe('')
    expect(within(phone).queryByLabelText('Code')).toBeNull()
    expect(signIns(core)).toHaveLength(3)
  })

  it('picks the phone from the devices Apple lists on press, and saves it and the minutes', async () => {
    const fm = findMyOf({ phone: { state: 'signed_in' }, items: { state: 'signed_in' } })
    const core = coreOf(() => fm)
      .handle(appleDevices, () => ({
        devices: [
          { id: 'device-a', name: 'Device A' },
          { id: 'device-b', name: '<b>Device B</b>' },
        ],
      }))
      .handle(setSettings, () => statusOf(fm))
    show(core)
    const phone = await screen.findByTestId('presence-apple-phone')
    // Apple is asked for the devices only on the owner's press.
    expect(core.calls.some((c) => c.action === appleDevices.name)).toBe(false)
    fireEvent.click(within(phone).getByRole('button', { name: 'Choose the phone' }))
    const pick = await within(phone).findByRole('combobox', { name: 'The phone' })
    // A device's name is outside text: shown as text, never as markup.
    expect(within(pick).getByRole('option', { name: '<b>Device B</b>' })).toBeTruthy()
    expect(pick.querySelector('b')).toBeNull()
    fireEvent.change(pick, { target: { value: 'device-a' } })
    await waitFor(() => {
      expect(core.calls.some((c) => c.action === setSettings.name)).toBe(true)
    })
    fireEvent.change(within(phone).getByRole('combobox', { name: 'Look for the phone every' }), {
      target: { value: '15' },
    })
    const items = screen.getByTestId('presence-apple-items')
    fireEvent.change(within(items).getByRole('combobox', { name: 'Ask for the items every' }), {
      target: { value: '30' },
    })
    await waitFor(() => {
      expect(core.calls.filter((c) => c.action === setSettings.name).map((c) => c.input)).toEqual([
        { phoneDeviceId: 'device-a' },
        { findMyMinutes: 15 },
        { itemsMinutes: 30 },
      ])
    })
    expect(core.calls.filter((c) => c.action === appleDevices.name)).toHaveLength(1)
  })

  it("says plainly when the helper isn't in this build, or a sign-in waits on a fix", async () => {
    const none = show(coreOf(() => findMyOf({ helper: false })))
    await screen.findByTestId('presence-no-helper')
    expect(screen.queryByRole('form', { name: /^Sign in to Apple/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull()
    none.unmount()
    show(coreOf(() => findMyOf({ items: { canSignIn: false } })))
    const items = await screen.findByTestId('presence-apple-items')
    expect(items.textContent).toMatch(
      /waits on a fix to the library that reads Find My.+ The phone works\./,
    )
    expect(within(items).queryByRole('button', { name: 'Sign in' })).toBeNull()
    expect(
      within(screen.getByTestId('presence-apple-phone')).getByRole('button', { name: 'Sign in' }),
    ).toBeTruthy()
  })

  it('offers nothing that asks Apple while Presence is paused, and keeps Sign out', async () => {
    // A paused answer: the helper wasn't asked, so neither sign-in says it can sign in.
    const fm = findMyOf({
      phone: { state: 'signed_in', canSignIn: false },
      items: { state: 'reauth_needed', canSignIn: false },
    })
    show(coreOf(() => fm).handle(status, () => ({ ...statusOf(fm), paused: true })))
    expect((await screen.findByTestId('presence-apple-paused')).textContent).toMatch(
      /paused, so nothing is asked of Apple/,
    )
    // The Items card's steps are said without their buttons.
    expect((await screen.findByTestId('presence-items-step')).textContent).toBe(
      'Apple wants a new code for the items.',
    )
    expect(screen.getByTestId('presence-phone').textContent).toBe(
      'Choose which device is the phone.',
    )
    const asks = /^(Sign in|Sign in again|Choose the phone|Change)$/
    expect(screen.queryAllByRole('button', { name: asks })).toEqual([])
    expect(
      within(screen.getByTestId('presence-apple-phone')).getByRole('button', { name: 'Sign out' }),
    ).toBeTruthy()
    // Paused wins over a sign-in that waits on a fix and the no-helper line.
    expect(document.body.textContent).not.toMatch(/waits on a fix|helper isn't/)
  })
})
