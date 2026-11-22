// The PC activity widget (#510, ADR-0036): today's time by the owner's groups, the app in front,
// the pause switch, the app list (the owner types an app's executable name: no action returns the
// names seen, decision 2), the titles switch, what is kept (by count and time, never a value) and
// "Delete everything" behind a confirmation. Every action here is the owner's alone.
import { useAction, useConnection, useOwner, useQuery } from '@silas/sdk/react'
import {
  Button,
  Card,
  COMPACT_STATE_TEXT,
  COMPACT_STATE_TONE,
  StaleBadge,
  Toggle,
  useWidgetPage,
  WidgetFrame,
  type CompactLine,
} from '@silas/ui'
import { useState, type CSSProperties } from 'react'
import {
  deleteApp,
  deleteGroup,
  Exe,
  forget,
  listApps,
  saveApp,
  saveGroup,
  setPaused,
  setSettings,
  today,
  updated,
} from '../contract.ts'
import { manifest } from '../manifest.ts'

const line: CSSProperties = { margin: '0 0 8px', color: 'var(--wb-text-secondary)' }
/** A fold's line, as other bodies draw their "More". */
const fold: CSSProperties = { color: 'var(--wb-text-muted)', fontSize: 11, fontWeight: 700 }
const row: CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }
const list: CSSProperties = { listStyle: 'none', margin: '0 0 8px', padding: 0 }
const name: CSSProperties = { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }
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
/** A select: its size and shape only; its colours come from the one select rule (the menu tokens). */
const choose: CSSProperties = {
  flex: 1,
  minWidth: 0,
  padding: '6px 10px',
  border: '1px solid var(--wb-control-border)',
  borderRadius: 12,
  font: 'inherit',
}

/** "1 h 5 min", "12 min". */
export const minutesText = (m: number): string =>
  m >= 60 ? `${String(Math.floor(m / 60))} h ${String(m % 60)} min` : `${String(m)} min`

export default function ActivityWidget() {
  const offline = useConnection() === 'offline'
  const { page } = useWidgetPage()
  const timeZone = useOwner()?.timeZone
  const day = useQuery(today, {}, { refreshOn: [updated] })
  const setup = useQuery(listApps, {}, { refreshOn: [updated] })
  const refresh = { invalidates: [today, listApps] }
  const pause = useAction(setPaused, refresh)
  const settings = useAction(setSettings, refresh)
  const addApp = useAction(saveApp, refresh)
  const removeApp = useAction(deleteApp, refresh)
  const addGroup = useAction(saveGroup, refresh)
  const removeGroup = useAction(deleteGroup, refresh)
  const wipe = useAction(forget, refresh)
  const [label, setLabel] = useState('')
  const [exe, setExe] = useState('')
  const [group, setGroup] = useState('')
  const [groupLabel, setGroupLabel] = useState('')
  const [confirming, setConfirming] = useState(false)
  const failed = [pause, settings, addApp, removeApp, addGroup, removeGroup, wipe].find(
    (m) => m.isError,
  )?.error

  const d = day.data
  const s = setup.data
  const total = d === undefined ? 0 : d.otherMinutes + d.groups.reduce((n, g) => n + g.minutes, 0)
  const compact: CompactLine = offline
    ? { value: '--', state: COMPACT_STATE_TEXT.offline, tone: COMPACT_STATE_TONE.offline }
    : d === undefined
      ? { value: '--', state: 'Loading', tone: 'neutral' }
      : { value: minutesText(total), state: d.paused ? 'Paused' : 'Today', tone: 'neutral' }
  const time = (at: string | null) =>
    at === null
      ? '--'
      : new Date(at).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short', timeZone })
  const appOk = label.trim() !== '' && Exe.safeParse(exe.trim()).success
  const groupName = (id: string | null) => s?.groups.find((g) => g.id === id)?.label ?? 'No group'

  return (
    <WidgetFrame
      family="glass"
      title={manifest.name}
      subtitle={d?.paused === true ? 'Paused' : undefined}
      compact={compact}
      width={320}
      page={page ? 'wide' : undefined}
      actions={
        <StaleBadge
          updatedAt={day.dataUpdatedAt > 0 ? new Date(day.dataUpdatedAt) : null}
          staleAfterMs={10 * 60_000}
          offline={offline}
        />
      }
    >
      <Card title="Today">
        {d === undefined ? (
          <p style={line}>Loading…</p>
        ) : (
          <>
            <ul data-testid="activity-groups" style={list}>
              {d.groups.map((g) => (
                <li key={g.id} style={row}>
                  <span style={name}>{g.label}</span>
                  <span>{minutesText(g.minutes)}</span>
                </li>
              ))}
              <li style={row}>
                <span style={name}>Other</span>
                <span>{minutesText(d.otherMinutes)}</span>
              </li>
            </ul>
            <p style={line}>
              {d.paused ? 'Paused: nothing is read.' : `In front: ${d.current?.label ?? 'nothing'}`}
            </p>
          </>
        )}
        <p style={{ ...row, margin: 0 }}>
          <span style={name}>Pause</span>
          <Toggle
            checked={d?.paused === true}
            label="Pause"
            disabled={offline || d === undefined}
            onChange={(next) => {
              pause.mutate({ paused: next })
            }}
          />
        </p>
      </Card>
      {failed == null ? null : (
        <p role="alert" style={{ ...line, color: 'var(--wb-tone-warn-to)' }}>
          That didn&apos;t work: {failed.message}
        </p>
      )}
      {/* The setup folds under one line, as other bodies fold theirs; open on the page (#844). */}
      <details open={page} style={{ marginTop: 8 }}>
        <summary style={{ ...fold, cursor: 'pointer' }}>Apps, groups and what is kept</summary>
        <div style={{ marginTop: 6 }}>
          <Card title="Apps">
            <ul data-testid="activity-apps" style={list}>
              {(s?.apps ?? []).map((a) => (
                <li key={a.id} style={{ ...row, marginBottom: 6 }}>
                  <span style={name}>{`${a.label} · ${groupName(a.groupId)}`}</span>
                  <Button
                    aria-label={`Remove ${a.label}`}
                    disabled={offline}
                    onClick={() => {
                      removeApp.mutate({ id: a.id })
                    }}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
            <form
              style={{ display: 'grid', gap: 6 }}
              onSubmit={(e) => {
                e.preventDefault()
                if (!appOk) return
                const input = { label: label.trim(), groupId: group === '' ? null : group }
                addApp.mutate(
                  { ...input, exes: [exe.trim()] },
                  {
                    onSuccess: () => {
                      setLabel('')
                      setExe('')
                    },
                  },
                )
              }}
            >
              <input
                aria-label="App name"
                placeholder="A name for the app"
                value={label}
                maxLength={40}
                style={field}
                onChange={(e) => {
                  setLabel(e.currentTarget.value)
                }}
              />
              <input
                aria-label="Executable"
                placeholder="Its executable, such as app-a.exe"
                value={exe}
                maxLength={128}
                style={field}
                onChange={(e) => {
                  setExe(e.currentTarget.value)
                }}
              />
              <div style={row}>
                <select
                  aria-label="Group"
                  value={group}
                  style={choose}
                  onChange={(e) => {
                    setGroup(e.currentTarget.value)
                  }}
                >
                  <option value="">No group</option>
                  {(s?.groups ?? []).map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.label}
                    </option>
                  ))}
                </select>
                <Button type="submit" disabled={!appOk || addApp.isPending || offline}>
                  Add app
                </Button>
              </div>
            </form>
          </Card>
          <Card title="Groups">
            <ul data-testid="activity-group-list" style={list}>
              {(s?.groups ?? []).map((g) => (
                <li key={g.id} style={{ ...row, marginBottom: 6 }}>
                  <span style={name}>{g.label}</span>
                  <Button
                    aria-label={`Remove ${g.label}`}
                    disabled={offline}
                    onClick={() => {
                      removeGroup.mutate({ id: g.id })
                    }}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
            <form
              style={row}
              onSubmit={(e) => {
                e.preventDefault()
                if (groupLabel.trim() === '') return
                addGroup.mutate(
                  { label: groupLabel.trim() },
                  {
                    onSuccess: () => {
                      setGroupLabel('')
                    },
                  },
                )
              }}
            >
              <input
                aria-label="Group name"
                placeholder="Such as Focus"
                value={groupLabel}
                maxLength={40}
                style={field}
                onChange={(e) => {
                  setGroupLabel(e.currentTarget.value)
                }}
              />
              <Button type="submit" disabled={groupLabel.trim() === '' || offline}>
                Add group
              </Button>
            </form>
          </Card>
          <Card title="What is kept">
            {s === undefined ? null : (
              <>
                <ul data-testid="activity-kept" style={list}>
                  {(
                    [
                      ['App time, kept 400 days', s.kept.spans, ' records'],
                      ['Window titles, kept a day', s.kept.titles, ''],
                    ] as const
                  ).map(([what, k, noun]) => (
                    <li key={what} style={{ marginBottom: 4 }}>
                      {`${what}: ${String(k.count)}${noun === '' || k.count !== 1 ? noun : ' record'}`}
                      {k.count === 0 ? null : (
                        <span style={{ color: 'var(--wb-text-muted)' }}>
                          {` · ${time(k.oldest)} to ${time(k.newest)}`}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
                <p style={{ ...row, margin: '0 0 8px' }}>
                  <span style={name}>Keep window titles</span>
                  <Toggle
                    checked={s.settings.titles}
                    label="Keep window titles"
                    disabled={offline}
                    onChange={(next) => {
                      settings.mutate({ titles: next })
                    }}
                  />
                </p>
              </>
            )}
            {confirming ? (
              <div
                role="alertdialog"
                aria-label="Delete everything"
                aria-describedby="activity-why"
              >
                <p id="activity-why" style={line}>
                  All app time and window titles go. The apps, groups and settings stay.
                </p>
                <div style={row}>
                  <Button
                    disabled={wipe.isPending || offline}
                    onClick={() => {
                      wipe.mutate(
                        {},
                        {
                          onSettled: () => {
                            setConfirming(false)
                          },
                        },
                      )
                    }}
                  >
                    Delete everything
                  </Button>
                  <Button
                    autoFocus
                    onClick={() => {
                      setConfirming(false)
                    }}
                  >
                    Keep
                  </Button>
                </div>
              </div>
            ) : (
              <Button
                onClick={() => {
                  setConfirming(true)
                }}
              >
                Delete everything
              </Button>
            )}
          </Card>
        </div>
      </details>
    </WidgetFrame>
  )
}
