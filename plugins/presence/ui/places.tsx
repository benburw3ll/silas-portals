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

export function PlacesCard({ offline }: { offline: boolean }) {
  const list = useQuery(places, {})
  const refresh = { invalidates: [places, status, kept] }
  const save = useAction(savePlace, refresh)
  const remove = useAction(deletePlace, refresh)
  const [draft, setDraft] = useState<Draft>(EMPTY)
  const input = inputOf(draft)
  const failed = [save, remove].find((m) => m.isError)?.error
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
          {named.map((p) => (
            <li key={p.id} style={{ ...row, marginBottom: 6 }}>
              <span style={name}>
                {p.label}
                {p.home ? ' · home' : ''}
              </span>
              <span style={{ color: 'var(--wb-text-muted)' }}>{String(p.radiusM)} m</span>
              <Button
                aria-label={`Change ${p.label}`}
                disabled={offline}
                onClick={() => {
                  setDraft(draftOf(p))
                }}
              >
                Change
              </Button>
              <Button
                aria-label={`Delete ${p.label}`}
                disabled={offline || remove.isPending}
                onClick={() => {
                  remove.mutate({ id: p.id })
                }}
              >
                Delete
              </Button>
            </li>
          ))}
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
        <p style={{ ...row, margin: 0 }}>
          <input
            aria-label="Radius in metres"
            inputMode="numeric"
            style={{ ...field, flex: '0 0 80px' }}
            value={draft.radiusM}
            onChange={(e) => {
              set({ radiusM: e.target.value })
            }}
          />
          <span style={{ flex: 1 }}>m · counts as home</span>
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
      {failed === undefined ? null : (
        <p role="alert" style={{ ...line, color: 'var(--wb-tone-warn-to)' }}>
          That didn&apos;t work: {failed.message}
        </p>
      )}
    </Card>
  )
}
