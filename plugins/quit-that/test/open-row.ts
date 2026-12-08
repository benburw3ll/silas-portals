// Opens a habit's row, as a click does, unless it already stands open: a lone habit's card is
// open from the start (#1438), and a click there would close it.
import { screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'

export async function openRow(name: string): Promise<HTMLElement> {
  const row = await screen.findByRole('button', { name: new RegExp(`^${name}: `) })
  if (row.getAttribute('aria-expanded') !== 'true') await userEvent.click(row)
  return row
}
