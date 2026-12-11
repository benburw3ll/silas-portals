// @vitest-environment jsdom
// The Apple row (O46, ADR-0087 decision 6): one sign-in in two steps (the Apple ID and password,
// then the code alone, neither kept), Sign out asking once, Apple ending the sign-in, a build with
// no helper, and the pause. Invented values only: Account A and Device A.
import { MockActionError } from '@silas/sdk/testing'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { appleDevices, appleSignIn, appleSignOut, type Status } from '../contract.ts'
import { ago, callsOf, coreOf, deviceOf, HOUR, show, SIGNED_IN, statusOf } from './body-core.tsx'

afterEach(() => {
  cleanup()
})

const APPLE_ID = 'Account A'
// Made up, and assembled here so no line holds a password.
const PASSWORD = ['made', 'up', 'words'].join('-')

type Answer =
  | { status: 'code_needed'; sentTo: 'device' | 'sms' }
  | { status: 'failed'; reason: 'bad_code' | 'expired' | 'no_answer' | 'refused' | 'no_helper' }
  | { status: 'signed_in' }

/** A core whose sign-in answers in turn, signing in on `signed_in`. */
function signingCore(answers: (Answer | Promise<Answer>)[]) {
  let now: Status = statusOf()
  return coreOf(() => now)
    .handle(appleSignIn, async () => {
      const next = answers.shift()
      if (next === undefined) throw new Error('asked once too often')
      const answer = await next
      if (answer.status === 'signed_in') now = statusOf({ apple: SIGNED_IN })
      return answer
    })
    .handle(appleDevices, () => ({
      devices: [deviceOf()],
      readAt: new Date().toISOString(),
      failed: null,
    }))
}

const apple = () => screen.getByTestId('presence-apple')

/** Opens the form and sends the first step. */
async function firstStep() {
  fireEvent.change(within(apple()).getByLabelText('Apple ID'), { target: { value: APPLE_ID } })
  fireEvent.change(within(apple()).getByLabelText('Password'), { target: { value: PASSWORD } })
  fireEvent.click(within(apple()).getByRole('button', { name: 'Sign in' }))
  await waitFor(() => {
    expect(within(apple()).queryByText(/couple of minutes/)).toBeNull()
  })
}

const sendCode = (code: string) => {
  fireEvent.change(within(apple()).getByLabelText('Code'), { target: { value: code } })
  fireEvent.click(within(apple()).getByRole('button', { name: 'Send the code' }))
}

describe('the Apple row', () => {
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
    await within(await screen.findByTestId('presence-apple')).findByText('Not signed in')
    fireEvent.click(within(apple()).getByRole('button', { name: 'Sign in' }))
    const password = within(apple()).getByLabelText<HTMLInputElement>('Password')
    expect(password.type).toBe('password')
    expect(password.getAttribute('autocomplete')).toBe('off')
    fireEvent.change(within(apple()).getByLabelText('Apple ID'), { target: { value: APPLE_ID } })
    fireEvent.change(password, { target: { value: PASSWORD } })
    fireEvent.click(within(apple()).getByRole('button', { name: 'Sign in' }))
    // While Apple is asked, the step says it can take a while and nothing can be pressed.
    await within(apple()).findByText(/couple of minutes/)
    expect(
      within(apple()).getByRole<HTMLButtonElement>('button', { name: /^Asking Apple/ }).disabled,
    ).toBe(true)
    expect(
      within(apple()).getByRole<HTMLButtonElement>('button', { name: 'Cancel' }).disabled,
    ).toBe(true)
    answerFirst({ status: 'code_needed', sentTo: 'sms' })
    // The code step says where Apple sent it; a wrong code, or no answer, keeps the step.
    await within(apple()).findByText(/Apple sent a six-digit code by text\./)
    sendCode('111111')
    await within(apple()).findByText(/That code wasn't right/)
    sendCode('222222')
    await within(apple()).findByText(/Apple didn't answer\. Try again/)
    sendCode('333333')
    await waitFor(() => {
      expect(apple().textContent).toMatch(/^Signed in since \S+/)
    })
    // The code step carries the code alone: no password and no Apple ID.
    expect(callsOf(core, appleSignIn)).toEqual([
      { appleId: APPLE_ID, password: PASSWORD },
      { code: '111111' },
      { code: '222222' },
      { code: '333333' },
    ])
    expect(within(apple()).queryByLabelText('Password')).toBeNull()
    expect(document.body.innerHTML).not.toContain(APPLE_ID)
    expect(document.body.innerHTML).not.toContain(PASSWORD)
    // Signed in, the devices are listed.
    await waitFor(() => {
      expect(screen.getAllByTestId('presence-device')).toHaveLength(1)
    })
  })

  it('empties the password with the first answer, and starts over when the sign-in ended', async () => {
    const core = signingCore([
      { status: 'failed', reason: 'refused' },
      { status: 'code_needed', sentTo: 'device' },
      { status: 'failed', reason: 'expired' },
    ])
    show(core)
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }))
    await firstStep()
    await within(apple()).findByText(/Apple refused that Apple ID or password/)
    expect(within(apple()).getByLabelText<HTMLInputElement>('Password').value).toBe('')
    await firstStep()
    await within(apple()).findByText(/Apple sent a six-digit code to your devices\./)
    sendCode('333333')
    // That sign-in is over: back to the Apple ID and password, both empty, with the reason.
    await within(apple()).findByText(/That sign-in ended/)
    expect(within(apple()).getByLabelText<HTMLInputElement>('Apple ID').value).toBe('')
    expect(within(apple()).getByLabelText<HTMLInputElement>('Password').value).toBe('')
    expect(within(apple()).queryByLabelText('Code')).toBeNull()
    expect(callsOf(core, appleSignIn)).toHaveLength(3)
    // Cancel closes the form; nothing typed stays.
    fireEvent.change(within(apple()).getByLabelText('Apple ID'), { target: { value: APPLE_ID } })
    fireEvent.click(within(apple()).getByRole('button', { name: 'Cancel' }))
    expect(within(apple()).queryByRole('form')).toBeNull()
    expect(document.body.innerHTML).not.toContain(APPLE_ID)
  })

  it('signs out after asking once, and says when Apple ended the sign-in', async () => {
    let now: Status = statusOf({ apple: SIGNED_IN })
    const core = coreOf(() => now)
      .handle(appleDevices, () => ({ devices: [], readAt: null, failed: null }))
      .handle(appleSignOut, () => {
        now = statusOf()
        return now
      })
    const view = show(core)
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }))
    const ask = screen.getByRole('alertdialog', { name: 'Sign out of Apple' })
    fireEvent.click(within(ask).getByRole('button', { name: 'Keep' }))
    expect(callsOf(core, appleSignOut)).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    fireEvent.click(
      within(screen.getByRole('alertdialog', { name: 'Sign out of Apple' })).getByRole('button', {
        name: 'Sign out',
      }),
    )
    await within(apple()).findByText('Not signed in')
    expect(callsOf(core, appleSignOut)).toEqual([{}])
    view.unmount()

    show(coreOf(() => statusOf({ apple: { state: 'reauth', since: null, endedAt: ago(HOUR) } })))
    await screen.findByTestId('presence-apple')
    await waitFor(() => {
      expect(apple().textContent).toMatch(/^Apple ended the sign-in on .+\.Sign in$/)
    })
    expect(within(apple()).getByRole('button', { name: 'Sign in' })).toBeTruthy()
    // Home or Away doesn't depend on it.
    expect(within(screen.getByTestId('presence-now')).getByText('Home')).toBeTruthy()
  })

  it('says to use the hub when a paired screen signs in or out, not that the hub is unreached', async () => {
    const HUB = "Do this on the hub: a paired screen can't sign in, connect or pair."
    const refuse = () => {
      throw new MockActionError('hub_only', HUB, 403)
    }
    const view = show(coreOf(() => statusOf()).handle(appleSignIn, refuse))
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }))
    await firstStep()
    expect((await within(apple()).findByText(HUB)).textContent).toBe(HUB)
    expect(within(apple()).queryByText(/didn't reach the hub/)).toBeNull()
    view.unmount()

    show(
      coreOf(() => statusOf({ apple: SIGNED_IN }))
        .handle(appleDevices, () => ({ devices: [], readAt: null, failed: null }))
        .handle(appleSignOut, refuse),
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }))
    fireEvent.click(
      within(screen.getByRole('alertdialog', { name: 'Sign out of Apple' })).getByRole('button', {
        name: 'Sign out',
      }),
    )
    expect((await within(apple()).findByText(HUB)).textContent).toBe(HUB)
  })

  it('is one line in a build with no helper, with no form', async () => {
    const core = signingCore([{ status: 'failed', reason: 'no_helper' }])
    show(core)
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }))
    await firstStep()
    expect((await screen.findByTestId('presence-no-helper')).textContent).toMatch(/no Apple helper/)
    expect(screen.queryByRole('form', { name: 'Sign in to Apple' })).toBeNull()
    expect(within(apple()).queryAllByRole('button')).toEqual([])
    expect(document.body.innerHTML).not.toContain(PASSWORD)
  })

  it('shows Sign in without its action while paused, and keeps Sign out', async () => {
    const core = coreOf(() => statusOf({ paused: true }))
    const view = show(core)
    const signIn = await within(
      await screen.findByTestId('presence-apple'),
    ).findByRole<HTMLButtonElement>('button', { name: 'Sign in' })
    expect(signIn.disabled).toBe(true)
    view.unmount()

    show(coreOf(() => statusOf({ paused: true, apple: SIGNED_IN })))
    const signOut = await within(
      await screen.findByTestId('presence-apple'),
    ).findByRole<HTMLButtonElement>('button', { name: 'Sign out' })
    expect(signOut.disabled).toBe(false)
  })
})
