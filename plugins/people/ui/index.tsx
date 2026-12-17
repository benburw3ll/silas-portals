// People's body (#1007). The screens are in docs/design/people.md. In the pane: the search at
// the top, then adding a person by name, Everyone, Coming up (#1128: the people first) and the
// Import contacts fold (#1008, ui/contacts.tsx), which the empty home opens too; while the owner
// types, the hits take the place of all of them. The subtitle is the `line` view's sentence. A person's card opens in place of the list, with Back. On the
// portal's page two columns: the same list on the left; on the right the open card (the first
// coming-up person when none is open) and every birthday by month under it.
// Every day comes from the server's own (`today` in people.list and people.upcoming), never this
// window's clock. The console tile is `cards.coming` (ui/tile.tsx).
import { useConnection } from '@silas/sdk/react'
import { StaleBadge, useWidgetPage, WidgetFrame } from '@silas/ui'
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { upcomingBirthdays } from '../dates.ts'
import { peopleLine, YEAR_DAYS } from '../glance.ts'
import { manifest } from '../manifest.ts'
import { AddPerson } from './add.tsx'
import { ComingUp } from './coming.tsx'
import { ImportContacts } from './contacts.tsx'
import { Everyone, type View } from './everyone.tsx'
import { PersonView } from './person.tsx'
import { Fold, muted, stack, useCircles, useComing, usePeople } from './pieces.tsx'
import { SearchBox, SearchResults, useSearch } from './search.tsx'
import { ComingTile } from './tile.tsx'
import { YearByMonth } from './year.tsx'

export const EMPTY_HOME = 'No one here yet. Add a person by name (the rest can wait),'
/** The empty home's way to the import: the end of its sentence, as a button. */
export const EMPTY_HOME_IMPORT = 'or bring birthdays in from a contacts file'

/** A button that reads as the words of a sentence. */
const linkButton: CSSProperties = {
  all: 'unset',
  cursor: 'pointer',
  color: 'var(--wb-text)',
  textDecoration: 'underline',
  textUnderlineOffset: 2,
}

const columns: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
  gap: 28,
  alignItems: 'start',
  minWidth: 0,
}

export default function Widget() {
  const { page } = useWidgetPage()
  const offline = useConnection() === 'offline'
  const peopleQ = usePeople()
  const comingQ = useComing()
  const circlesQ = useCircles()
  const [open, setOpen] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [importing, setImporting] = useState(false)
  // Everyone's view, kept here so it is still the one picked after a card closes.
  const [view, setView] = useState<View>('circles')
  const data = peopleQ.data
  const everyone = data?.people ?? []
  const search = useSearch(everyone, query)

  // On the page the card sits at the top of its column: a person pressed far down the list
  // brings it into view, or the press would seem to do nothing.
  const cardBox = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!page || open === null) return
    const box = cardBox.current
    if (box !== null && typeof box.scrollIntoView === 'function') {
      box.scrollIntoView({ block: 'nearest' })
    }
  }, [page, open])

  const close = () => {
    setOpen(null)
  }
  // The same sentence as the rail's line: the people kept, and a birthday close by. Loading… only
  // while the first read is on its way: a failed one says so in the body.
  const subtitle =
    data === undefined
      ? peopleQ.isError
        ? undefined
        : 'Loading…'
      : peopleLine(
          everyone.filter((p) => p.archivedAt === null).length,
          upcomingBirthdays(everyone, data.today, YEAR_DAYS),
        )

  let body: ReactNode
  if (data === undefined) {
    body =
      peopleQ.error === null ? (
        <p style={muted}>Loading…</p>
      ) : (
        // A failed read in Money's style (plugins/money/ui): one red line.
        <p role="alert" style={{ margin: 0, fontSize: 13, color: 'var(--wb-tone-bad)' }}>
          {peopleQ.error.message}
        </p>
      )
  } else if (!page && open !== null) {
    body = <PersonView key={open} id={open} today={data.today} onBack={close} onGone={close} />
  } else {
    const today = data.today
    const active = everyone.filter((p) => p.archivedAt === null)
    const searching = active.length > 0 && query.trim() !== ''
    const circles = circlesQ.data?.circles ?? []
    const list = (
      <div style={stack(20)} data-col="list">
        {active.length > 0 && (
          <SearchBox
            value={query}
            onChange={setQuery}
            onEnter={() => {
              const first = search.hits[0]
              if (first !== undefined) setOpen(first.id)
            }}
          />
        )}
        {searching && (
          <SearchResults
            query={query}
            hits={search.hits}
            waiting={search.waiting}
            onOpen={setOpen}
            onAdded={(id) => {
              setQuery('')
              setOpen(id)
            }}
          />
        )}
        {/* Hidden, not gone, while searching: a half-typed person keeps what was typed. */}
        <div style={searching ? { display: 'none' } : stack(20)}>
          <AddPerson circles={circles} today={today} onOpen={setOpen} />
          {everyone.length === 0 ? (
            <p style={muted} data-empty-home="">
              {EMPTY_HOME}{' '}
              <button
                type="button"
                style={linkButton}
                onClick={() => {
                  setImporting(true)
                }}
              >
                {EMPTY_HOME_IMPORT}
              </button>
              .
            </p>
          ) : (
            <>
              <Everyone
                people={everyone}
                circles={circles}
                onOpen={setOpen}
                view={view}
                onView={setView}
              />
              {comingQ.data !== undefined && (
                <ComingUp
                  birthdays={comingQ.data.birthdays}
                  texts={comingQ.data.texts}
                  onOpen={setOpen}
                />
              )}
            </>
          )}
          {/* In the same place with or without people, so a finished import keeps its line. */}
          <Fold label="Import contacts" open={importing} onToggle={setImporting}>
            {() => <ImportContacts known={everyone} today={today} />}
          </Fold>
        </div>
      </div>
    )
    if (!page) {
      body = list
    } else {
      // The card beside the list: the one opened, else the next birthday's person.
      const shown =
        open ??
        comingQ.data?.birthdays[0]?.personId ??
        upcomingBirthdays(everyone, today, YEAR_DAYS)[0]?.personId ??
        null
      body = (
        <div style={columns}>
          {list}
          <div style={stack(20)} data-col="card">
            {shown !== null ? (
              // The margin clears the frame's header, which stays at the top as the page scrolls.
              <div ref={cardBox} style={{ minWidth: 0, scrollMarginTop: 80 }}>
                <PersonView key={shown} id={shown} today={today} onGone={close} />
              </div>
            ) : (
              active.length > 0 && <p style={muted}>Pick someone to see their card.</p>
            )}
            <YearByMonth people={everyone} today={today} onOpen={setOpen} />
          </div>
        </div>
      )
    }
  }

  return (
    <WidgetFrame
      family="panel"
      title={manifest.name}
      width={360}
      page={page ? 'wide' : undefined}
      subtitle={subtitle}
      actions={
        <StaleBadge
          updatedAt={data === undefined ? null : new Date(data.at)}
          staleAfterMs={Number.POSITIVE_INFINITY}
          offline={offline}
        />
      }
    >
      <div data-people-body="" data-page={page ? 'wide' : 'pane'} style={{ minWidth: 0 }}>
        {body}
      </div>
    </WidgetFrame>
  )
}

/** The cards this portal draws in a slot window, by glance view id (manifest.ts). */
export const cards = { coming: ComingTile }
