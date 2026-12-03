// The owner's named places (#509), in Presence's widget: each with its radius and whether it
// counts as home, a form to add or change one (a label, a centre and a radius), and delete. Only
// the owner sees them: no other caller may read the places (presence.places ships Never).
import { useAction, useQuery } from '@silas/sdk/react'
import { Button, Card, Toggle } from '@silas/ui'
import { useState, type CSSProperties } from 'react'
import {
  DEFAULT_RADIUS_M,
  deletePlace,
  kept,
  places,
  savePlace,
  status,
  type Place,
} from '../contract.ts'

const line: CSSProperties = { margin: '0 0 8px', color: 'var(--wb-text-secondary)' }
const row: CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }
const field: CSSProperties = {
  flex: 1,
  minWidth: 0,
  padding: '6px 10px',
  border: '1px solid var(--wb-control-border)',
  borderRadius: 12,
  background: 'var(--wb-control-bg)',
  color: 'inherit',
  font: 'inherit',
}
/** A quiet control (the shared Button, drawn plain): a row's Change and Delete. */
const quiet: CSSProperties = {
  background: 'transparent',
  borderColor: 'transparent',
  padding: '2px 6px',
  color: 'var(--wb-text-secondary)',
}
const name: CSSProperties = {
  flex: 1,
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

interface Draft {
  id: string | null
  label: string
  lat: string
  lon: string
  radiusM: string
  home: boolean
}

const EMPTY: Draft = {
  id: null,
  label: '',
  lat: '',
  lon: '',
  radiusM: String(DEFAULT_RADIUS_M),
  home: false,
}

const draftOf = (p: Place): Draft => ({
  id: p.id,
  label: p.label,
  lat: String(p.lat),
  lon: String(p.lon),
  radiusM: String(p.radiusM),
  home: p.home,
})

/** The draft as `presence.savePlace` takes it, or null while it isn't one. */
function inputOf(d: Draft) {
  const number = (s: string) => (s.trim() === '' ? Number.NaN : Number(s))
  const parsed = savePlace.input.safeParse({
    id: d.id,
    label: d.label,
    lat: number(d.lat),
    lon: number(d.lon),
    radiusM: number(d.radiusM),
    home: d.home,
  })
  return parsed.success ? parsed.data : null
}

/** The add form's Label field: the Items card's "Add a place" step puts the keyboard there. */
export const PLACE_LABEL_ID = 'presence-place-label'

export function PlacesCard({ offline }: { offline: boolean }) {
  const list = useQuery(places, {})
  const refresh = { invalidates: [places, status, kept] }
  const save = useAction(savePlace, refresh)
  const remove = useAction(deletePlace, refresh)
  const [draft, setDraft] = useState<Draft>(EMPTY)
  // The place whose Delete is asking once more (#854); one at a time.
  const [deleting, setDeleting] = useState<string | null>(null)
  const input = inputOf(draft)
  // The latest change's failure only (#922): a line from an earlier one goes once a later
  // change, of any kind, has been made.
  const failed = [save, remove].reduce((a, b) => (b.submittedAt > a.submittedAt ? b : a)).error
  const set = (patch: Partial<Draft>) => {
    setDraft({ ...draft, ...patch })
  }
  const named = list.data?.places ?? []

  return (
    <Card title="Places">
      {named.length === 0 ? (
        <p style={line}>No places yet. A location shared over Telegram is matched to these.</p>
      ) : (
        <ul data-testid="presence-places" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {named.map((p) =>
            deleting === p.id ? (
              // Delete asks once more, in the row's place (#854).
              <li
                key={p.id}
                role="group"
                aria-label={`Delete ${p.label}?`}
                style={{ ...row, marginBottom: 6 }}
              >
                {/* The question wraps: what is being deleted is never cut. */}
                <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
                  Delete {p.label}?
                </span>
                <Button
                  disabled={offline || remove.isPending}
                  onClick={() => {
                    remove.mutate(
                      { id: p.id },
                      {
                        onSettled: () => {
                          setDeleting(null)
                        },
                      },
                    )
                  }}
                >
                  Yes, delete
                </Button>
                <Button
                  autoFocus
                  onClick={() => {
                    setDeleting(null)
                  }}
                >
                  Keep
                </Button>
              </li>
            ) : (
              // The name has its own line, so two places that start alike can be told apart.
              <li key={p.id} style={{ ...row, marginBottom: 6 }}>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ ...name, display: 'block' }} title={p.label}>
                    {p.label}
                  </span>
                  <span style={{ display: 'block', fontSize: 12, color: 'var(--wb-text-muted)' }}>
                    {String(p.radiusM)} m{p.home ? ' · home' : ''}
                  </span>
                </span>
                <Button
                  style={quiet}
                  aria-label={`Change ${p.label}`}
                  disabled={offline}
                  onClick={() => {
                    setDraft(draftOf(p))
                  }}
                >
                  Change
                </Button>
                <Button
                  style={quiet}
                  aria-label={`Delete ${p.label}`}
                  disabled={offline}
                  onClick={() => {
                    setDeleting(p.id)
                  }}
                >
                  Delete
                </Button>
              </li>
            ),
          )}
        </ul>
      )}
      <form
        aria-label={draft.id === null ? 'Add a place' : 'Change a place'}
        style={{ display: 'grid', gap: 6, marginTop: 8 }}
        onSubmit={(e) => {
          e.preventDefault()
          if (input === null) return
          save.mutate(input, {
            onSuccess: () => {
              setDraft(EMPTY)
            },
          })
        }}
      >
        <input
          id={PLACE_LABEL_ID}
          aria-label="Label"
          placeholder="Label"
          maxLength={40}
          style={field}
          value={draft.label}
          onChange={(e) => {
            set({ label: e.target.value })
          }}
        />
        <div style={row}>
          <input
            aria-label="Latitude"
            placeholder="Latitude"
            inputMode="decimal"
            style={field}
            value={draft.lat}
            onChange={(e) => {
              set({ lat: e.target.value })
            }}
          />
          <input
            aria-label="Longitude"
            placeholder="Longitude"
            inputMode="decimal"
            style={field}
            value={draft.lon}
            onChange={(e) => {
              set({ lon: e.target.value })
            }}
          />
        </div>
        <label style={{ ...row, margin: 0 }}>
          <span style={{ flex: 1 }}>Radius</span>
          <input
            aria-label="Radius in metres"
            inputMode="numeric"
            style={{ ...field, flex: '0 0 80px' }}
            value={draft.radiusM}
            onChange={(e) => {
              set({ radiusM: e.target.value })
            }}
          />
          <span>m</span>
        </label>
        <p style={{ ...row, margin: 0 }}>
          <span style={{ flex: 1 }}>Counts as home</span>
          <Toggle
            checked={draft.home}
            label="Counts as home"
            onChange={(home) => {
              set({ home })
            }}
          />
        </p>
        <p style={{ ...row, margin: 0 }}>
          <Button
            type="submit"
            variant="primary"
            disabled={input === null || offline || save.isPending}
          >
            {draft.id === null ? 'Add place' : 'Save place'}
          </Button>
          {draft.id === null ? null : (
            <Button
              onClick={() => {
                setDraft(EMPTY)
              }}
            >
              Cancel
            </Button>
          )}
        </p>
      </form>
      {failed === null ? null : (
        <p role="alert" style={{ ...line, color: 'var(--wb-tone-warn-to)' }}>
          That didn&apos;t work: {failed.message}
        </p>
      )}
    </Card>
  )
}
