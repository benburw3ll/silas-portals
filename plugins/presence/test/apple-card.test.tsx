// @vitest-environment jsdom
// The body's Apple card (#1374, #1375): the sign-in's two steps, the phone picked from the
// devices Apple lists on the owner's press, the minutes, and the lines for a build with no
// helper and a sign-in that waits on a fix. Invented values only: Account A, Device A, Device B.
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { appleDevices, appleSignIn, setSettings } from '../contract.ts'
import { coreOf, findMyOf, show, statusOf } from './find-my-body.tsx'

afterEach(() => {
  cleanup()
})

const APPLE_ID = 'Account A'
// Made up, and assembled here so no line holds a password.
const PASSWORD = ['made', 'up', 'words'].join('-')

type Answer =
  | { status: 'code_needed'; sentTo: 'sms' }
  | { status: 'failed'; reason: 'bad_code' }
  | { status: 'signed_in' }

describe('the Apple card', () => {
  it('signs in with the Apple ID and password, then the code, and keeps neither', async () => {
    let fm = findMyOf()
    const answers: Answer[] = [
      { status: 'code_needed', sentTo: 'sms' },
      { status: 'failed', reason: 'bad_code' },
      { status: 'signed_in' },
    ]
    const core = coreOf(() => fm).handle(appleSignIn, () => {
      const answer = answers.shift()
      if (answer === undefined) throw new Error('asked once too often')
      if (answer.status === 'signed_in') fm = findMyOf({ phone: { state: 'signed_in' } })
      return answer
    })
    show(core)
    const phone = await screen.findByTestId('presence-apple-phone')
    fireEvent.click(within(phone).getByRole('button', { name: 'Sign in' }))
    const password = within(phone).getByLabelText<HTMLInputElement>('Password')
    expect(password.type).toBe('password')
    expect(password.getAttribute('autocomplete')).toBe('off')
    fireEvent.change(within(phone).getByLabelText('Apple ID'), { target: { value: APPLE_ID } })
    fireEvent.change(password, { target: { value: PASSWORD } })
    fireEvent.click(within(phone).getByRole('button', { name: 'Sign in' }))
    // The code step says where Apple sent it; a wrong code keeps the field to type it again.
    await within(phone).findByText(/Apple sent a six-digit code by text\./)
    fireEvent.change(within(phone).getByLabelText('Code'), { target: { value: '111111' } })
    fireEvent.click(within(phone).getByRole('button', { name: 'Send the code' }))
    await within(phone).findByText(/Apple didn't take that code/)
    fireEvent.change(within(phone).getByLabelText('Code'), { target: { value: '222222' } })
    fireEvent.click(within(phone).getByRole('button', { name: 'Send the code' }))
    await within(phone).findByText('Signed in')
    expect(core.calls.filter((c) => c.action === appleSignIn.name).map((c) => c.input)).toEqual([
      { account: 'phone', appleId: APPLE_ID, password: PASSWORD },
      { account: 'phone', appleId: APPLE_ID, password: PASSWORD, code: '111111' },
      { account: 'phone', appleId: APPLE_ID, password: PASSWORD, code: '222222' },
    ])
    // Once signed in, the form and what was typed into it are gone.
    expect(within(phone).queryByLabelText('Password')).toBeNull()
    expect(document.body.innerHTML).not.toContain(APPLE_ID)
    expect(document.body.innerHTML).not.toContain(PASSWORD)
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
})
