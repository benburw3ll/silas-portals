// A person's card: everything kept about one person, their notes and gift ideas, with Edit,
// Archive and Delete. It opens in place of the list in the pane, and beside it on the wide page.
import type { ReactElement } from 'react'

export interface PersonViewProps {
  /** The person to show; the card loads them with people.get. */
  id: string
  /** The owner's day, from people.list. */
  today: string
  /** Back to the list (Escape too). Left out on the wide page, where the card sits beside the list. */
  onBack?: () => void
  /** Called once the person is deleted, so the list closes the card. */
  onGone: () => void
}

/** The card. A stub until the card's builder lands it. */
export function PersonView(_props: PersonViewProps): ReactElement | null {
  return null
}
