import { useMutation, useQueryClient } from '@tanstack/react-query'
import { canonicalTimeZone, type OwnerProfile } from '@silas/sdk'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { invoke } from '@tauri-apps/api/core'
import { inShell, noteRefusal } from '../shell.ts'
import { Button, Card } from '@silas/ui'
import { useState, type SyntheticEvent } from 'react'
import { z } from 'zod'
import { ABOUT_ME_FACTS, ABOUT_ME_LINE } from './aboutMe.ts'
import { coreKey, Hotkeys, Layout, Profile, useCoreGet } from './api.ts'
import styles from './Hub.module.css'
import { ConsentCard } from './ConsentCard.tsx'
import { DevicesCard } from './DevicesCard.tsx'
import { LoadLine } from './LoadLine.tsx'
import { useAboutMeConverted } from './memoryApi.ts'
import { pageHref } from './route.ts'

const TIME_ZONES = Intl.supportedValuesOf('timeZone')
const HotkeysSaved = z.object({ hotkeys: Hotkeys })

export function SettingsPage() {
  const profile = useCoreGet('/v1/profile', Profile)
  return (
    <>
      <h1>Settings</h1>
      <p className={styles.lead}>
        Who you are, the keys that open things, and where your data may go.
      </p>
      <LoadLine read={profile} />
      <div className={styles.cards}>
        {/* The form starts from the first profile loaded and keeps its own edits from there. */}
        {profile.data !== undefined && (
          <ProfileForm
            initial={profile.data.profile}
            foldersInUse={profile.data.exportFoldersInUse ?? []}
          />
        )}
        <HotkeysCard />
        <ConsentCard />
        <DevicesCard />
      </div>
    </>
  )
}

/**
 * Asks the shell to register the saved keys now and report them; it reads them from core, never
 * from the page. Outside the app there is no shell.
 */
const shellSync = (): Promise<unknown> =>
  inShell()
    ? invoke('hotkeys_changed').catch((err: unknown) => {
        noteRefusal(err)
        console.error('The shell refused hotkeys_changed', err)
      })
    : Promise.resolve()

/**
 * The desktop's show-or-hide keys: the shell's own, not a setting (apps/desktop shortcuts.rs),
 * written as the fields here write keys ("Super" for the Windows key).
 */
const TOGGLE_KEYS = 'Super+Shift+W'
const TAKEN = 'Taken by another app'

/**
 * The hotkeys (#504): the command bar's keys and the finding box's (#505), which the owner changes
 * here, and the desktop's own show-or-hide keys, each with "Taken by another app" when the shell
 * couldn't register it. The key rule is said once, over the fields (#820).
 */
export function HotkeysCard() {
  const layout = useCoreGet('/v1/layout', Layout)
  const hotkeys = layout.data?.hotkeys
  // A core from before the hotkeys has none to show.
  if (layout.data !== undefined && hotkeys === undefined) return null
  // On its way, or failed: the card says so in its place rather than going missing (#899).
  if (hotkeys === undefined) {
    return (
      <Card title="Hotkeys">
        <LoadLine read={layout} />
      </Card>
    )
  }
  const status = layout.data?.hotkeyStatus
  return (
    <Card title="Hotkeys">
      <div className={styles.form}>
        <p className={styles.hint}>
          Click a field and press the keys, or type them. Super is the Windows key: use Super, Ctrl
          or Alt, then a key, such as <code>Super+Shift+Space</code>.
        </p>
        <HotkeyForm
          which="bar"
          label="Prompt"
          initial={hotkeys.bar}
          taken={status?.bar === 'taken'}
        />
        {hotkeys.finding !== undefined && (
          <HotkeyForm
            which="finding"
            label="Save a finding"
            initial={hotkeys.finding}
            taken={status?.finding === 'taken'}
          />
        )}
        <p className={styles.hint}>
          Show or hide the desktop: <code>{TOGGLE_KEYS}</code> (fixed)
          {status?.toggle === 'taken' && <span className={styles.error}> {TAKEN}</span>}
        </p>
      </div>
    </Card>
  )
}

/** The keys a hotkey may end in, by `KeyboardEvent.code`, in the words core accepts. */
function keyOf(code: string): string | null {
  const letter = /^Key([A-Z])$/.exec(code)
  if (letter !== null) return letter[1] ?? null
  const digit = /^Digit([0-9])$/.exec(code)
  if (digit !== null) return digit[1] ?? null
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code
  const named = ['Space', 'Backquote', 'Minus', 'Equal', 'Comma', 'Period', 'Slash', 'Semicolon']
  return named.includes(code) || code === 'Quote' ? code : null
}

/**
 * The chord a key press names, as core's `HotkeyKeys` reads it ("Super+Shift+F"), or null when
 * the press isn't one to record (#868). Only what a hotkey for the whole desktop would be: Super
 * or Alt held, or Ctrl with Shift. Ctrl with one key stays the field's own (copy, paste, select
 * all), and a key alone types.
 */
export function chordOf(e: {
  code: string
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
}): string | null {
  if (!(e.metaKey || e.altKey || (e.ctrlKey && e.shiftKey))) return null
  const key = keyOf(e.code)
  if (key === null) return null
  // Ctrl+Shift+Z and Ctrl+Shift+V stay the field's own too (redo, paste as plain text).
  if (!e.metaKey && !e.altKey && (key === 'Z' || key === 'V')) return null
  const held = [
    e.metaKey ? 'Super' : '',
    e.ctrlKey ? 'Ctrl' : '',
    e.altKey ? 'Alt' : '',
    e.shiftKey ? 'Shift' : '',
  ].filter(Boolean)
  return [...held, key].join('+')
}

function HotkeyForm({
  which,
  label,
  initial,
  taken,
}: {
  which: 'bar' | 'finding'
  label: string
  initial: string
  taken: boolean
}) {
  const client = useCore()
  const queryClient = useQueryClient()
  const [keys, setKeys] = useState(initial)
  const save = useMutation<z.output<typeof HotkeysSaved>, CoreError, string>({
    mutationFn: (keys) =>
      client.request('PATCH', '/v1/layout/hotkeys', HotkeysSaved, { body: { [which]: keys } }),
    // The shell's report lands before the page reads the layout again.
    onSuccess: async () => {
      await shellSync()
      await queryClient.invalidateQueries({ queryKey: coreKey('/v1/layout') })
    },
  })
  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault()
        save.mutate(keys.trim())
      }}
    >
      <label className={styles.field}>
        {label}
        <input
          value={keys}
          maxLength={64}
          spellCheck={false}
          onChange={(e) => {
            // "Saved." and a refusal are about the keys as they were sent (#819); a save in
            // flight keeps its button busy.
            if (!save.isPending) save.reset()
            setKeys(e.currentTarget.value)
          }}
          // Pressing a chord writes it (#868); anything else types as before.
          onKeyDown={(e) => {
            const chord = chordOf(e)
            if (chord === null) return
            e.preventDefault()
            if (!save.isPending) save.reset()
            setKeys(chord)
          }}
        />
      </label>
      <div className={styles.actions}>
        {/* Plain: the page's one blue button is the profile's Save (#820). */}
        <Button type="submit" disabled={save.isPending}>
          Use these keys
        </Button>
        {taken && <span className={styles.error}>{TAKEN}</span>}
        {save.isSuccess && <span className={styles.ok}>Saved.</span>}
        {save.error !== null && (
          <span className={styles.error} role="alert">
            {hotkeyRefusal(save.error)}
          </span>
        )}
      </div>
    </form>
  )
}

/**
 * Why core refused the keys, as a sentence (#814): the layout routes answer
 * `{ error, issues: [{ message }] }` with no path, and the message leads with "Layout setting:".
 */
export function hotkeyRefusal(err: CoreError): string {
  const said: unknown = err.issues?.[0]?.message
  const text = (typeof said === 'string' && said !== '' ? said : err.message).replace(
    /^Layout setting: /,
    '',
  )
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** One folder per line; no lines means the default. */
const parseFolders = (text: string): string[] | null => {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '')
  return lines.length === 0 ? null : lines
}

/**
 * Both empty means no location. Anything else goes as numbers, and core names the field it
 * refuses (a blank or a word becomes NaN, which JSON sends as null).
 */
const parseLocation = (lat: string, lon: string): OwnerProfile['location'] =>
  lat.trim() === '' && lon.trim() === ''
    ? null
    : { lat: Number(lat.trim() === '' ? NaN : lat), lon: Number(lon.trim() === '' ? NaN : lon) }

/**
 * What core answers from the profile, read again after a save so no page keeps the old answer:
 * a sun automation's "needs a location", a nudge's next start in the owner's time zone, and
 * Silas's prompt with the owner's name.
 */
const PROFILE_READS = ['/v1/automations', '/v1/nudges', '/v1/assistant'] as const

function ProfileForm({
  initial,
  foldersInUse,
}: {
  initial: OwnerProfile
  foldersInUse: readonly string[]
}) {
  const client = useCore()
  const queryClient = useQueryClient()
  const [form, setForm] = useState(initial)
  const converted = useAboutMeConverted()
  const [folders, setFolders] = useState((initial.exportFolders ?? []).join('\n'))
  const [lat, setLat] = useState(initial.location === null ? '' : String(initial.location.lat))
  const [lon, setLon] = useState(initial.location === null ? '' : String(initial.location.lon))
  const save = useMutation<z.output<typeof Profile>, CoreError, OwnerProfile>({
    mutationFn: (body) => client.request('PATCH', '/v1/profile', Profile, { body }),
    onSuccess: (saved) => {
      queryClient.setQueryData(coreKey('/v1/profile'), saved)
      for (const path of PROFILE_READS) {
        void queryClient.invalidateQueries({ queryKey: coreKey(path) })
      }
    },
  })
  /** An edit: "Saved." and a refusal were about the form as it was sent (#819). */
  const edited = () => {
    if (!save.isPending) save.reset()
  }
  const set = <K extends keyof OwnerProfile>(key: K, value: OwnerProfile[K]) => {
    edited()
    setForm((f) => ({ ...f, [key]: value }))
  }
  const onSubmit = (e: SyntheticEvent) => {
    e.preventDefault()
    save.mutate({
      ...form,
      exportFolders: parseFolders(folders),
      location: parseLocation(lat, lon),
    })
  }
  return (
    <Card title="Owner profile">
      <form className={styles.form} onSubmit={onSubmit}>
        <div className={styles.row}>
          <label className={styles.field}>
            Name
            <input
              value={form.name}
              maxLength={100}
              onChange={(e) => {
                set('name', e.currentTarget.value)
              }}
            />
          </label>
          <label className={styles.field}>
            Time zone
            <input
              list="wb-time-zones"
              value={form.timeZone}
              onChange={(e) => {
                set('timeZone', e.currentTarget.value)
              }}
            />
            <datalist id="wb-time-zones">
              {TIME_ZONES.map((tz) => (
                <option key={tz} value={tz} />
              ))}
            </datalist>
          </label>
        </div>
        <p className={styles.hint}>
          Silas uses your name. The time zone sets when a day starts and ends.
        </p>
        {/* Said at once, not after Save (#903), by the check core itself makes on the name. */}
        {canonicalTimeZone(form.timeZone.trim()) === null && (
          <p className={styles.setup} role="status">
            Not a time zone this computer knows: pick one from the list.
          </p>
        )}
        <div className={styles.row}>
          <UnitSelect
            label="Weight"
            value={form.units.weight}
            options={['kg', 'lb']}
            onChange={(weight) => {
              set('units', { ...form.units, weight })
            }}
          />
          <UnitSelect
            label="Length"
            value={form.units.length}
            options={['cm', 'in']}
            onChange={(length) => {
              set('units', { ...form.units, length })
            }}
          />
          <UnitSelect
            label="Temperature"
            value={form.units.temperature}
            options={['c', 'f']}
            onChange={(temperature) => {
              set('units', { ...form.units, temperature })
            }}
          />
        </div>
        {/* Memory owns "About me" (#1440): the same sentence as there, and once the text has
            become facts, a line pointing there in place of the box. */}
        {converted.data === true ? (
          <p className={styles.field}>
            About me
            <span className={styles.hint}>
              {ABOUT_ME_FACTS} <a href={pageHref('memory', location.hash)}>Open Memory</a>
            </span>
          </p>
        ) : (
          <label className={styles.field}>
            About me
            <textarea
              value={form.aboutMe}
              maxLength={4000}
              aria-describedby="wb-about-me-hint"
              onChange={(e) => {
                set('aboutMe', e.currentTarget.value)
              }}
            />
            <span id="wb-about-me-hint" className={styles.hint}>
              {ABOUT_ME_LINE}
            </span>
          </label>
        )}
        <label className={styles.field}>
          Export folders (optional), one per line
          <textarea
            value={folders}
            aria-describedby="wb-export-folders-hint"
            placeholder={
              foldersInUse.length === 0 ? 'None: database only' : foldersInUse.join('\n')
            }
            rows={3}
            onChange={(e) => {
              edited()
              setFolders(e.currentTarget.value)
            }}
          />
        </label>
        <p id="wb-export-folders-hint" className={styles.hint}>
          Everything is kept in the Silas Portals database. A folder here also gets readable copies,
          under each portal&apos;s name. Leave it empty to keep the database as the only copy.
        </p>
        <div className={styles.row}>
          <label className={styles.field}>
            Latitude (optional)
            <input
              inputMode="decimal"
              value={lat}
              placeholder="None"
              onChange={(e) => {
                edited()
                setLat(e.currentTarget.value)
              }}
            />
          </label>
          <label className={styles.field}>
            Longitude (optional)
            <input
              inputMode="decimal"
              value={lon}
              placeholder="None"
              onChange={(e) => {
                edited()
                setLon(e.currentTarget.value)
              }}
            />
          </label>
        </div>
        <p className={styles.hint}>
          The location is only for sunrise and sunset in automations, kept to one decimal place
          (about 11 km). Portals never see it. Leave both empty for none.
        </p>
        <div className={styles.actions}>
          <Button type="submit" variant="primary" disabled={save.isPending}>
            Save
          </Button>
          {save.isSuccess && <span className={styles.ok}>Saved.</span>}
          {save.error !== null && <SaveError error={save.error} />}
        </div>
      </form>
    </Card>
  )
}

/**
 * An issue's path as core sent it, without a list's index (`exportFolders.0`); a route's own
 * refusal may carry a message and no path.
 */
const pathOf = (issue: unknown): string => {
  const path = (issue as { path?: unknown }).path
  return Array.isArray(path) ? path.filter((part) => typeof part !== 'number').join('.') : ''
}

/** The profile's fields by their path in a refusal, in the form's own words (#819). */
const FIELD_LABELS: Readonly<Record<string, string>> = {
  name: 'Name',
  timeZone: 'Time zone',
  'units.weight': 'Weight',
  'units.length': 'Length',
  'units.temperature': 'Temperature',
  aboutMe: 'About me',
  exportFolders: 'Export folders',
  location: 'Latitude and longitude',
  'location.lat': 'Latitude',
  'location.lon': 'Longitude',
}

/**
 * A refused profile save: the fields to check by their labels, each once; with a path the form
 * doesn't know, core's own words.
 */
export function profileRefusal(error: CoreError): string {
  const paths = [...new Set((error.issues ?? []).map(pathOf).filter(Boolean))]
  const labels = paths.flatMap((p) => (Object.hasOwn(FIELD_LABELS, p) ? [FIELD_LABELS[p]] : []))
  if (paths.length > 0 && labels.length === paths.length) return `Check: ${labels.join(', ')}.`
  const said: unknown = error.issues?.[0]?.message
  return typeof said === 'string' && said !== '' ? said : error.message
}

function SaveError({ error }: { error: CoreError }) {
  return (
    <span className={styles.error} role="alert">
      {profileRefusal(error)}
    </span>
  )
}

function UnitSelect<V extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: V
  options: readonly V[]
  onChange: (value: V) => void
}) {
  return (
    <label className={styles.field}>
      {label}
      <select
        value={value}
        onChange={(e) => {
          onChange(e.currentTarget.value as V)
        }}
      >
        {options.map((o) => (
          <option key={o} value={o}>
            {o === 'c' ? '°C' : o === 'f' ? '°F' : o}
          </option>
        ))}
      </select>
    </label>
  )
}
