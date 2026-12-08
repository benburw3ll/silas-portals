// The weekly brief's card (#147), on the Alerts page since #1440: what Silas sends on Telegram
// lives in one place. The one message Silas sends without being asked, off until the owner turns
// it on here, at the day and time set here. Each change saves at once, as the rest of the Alerts
// page does: PATCH /v1/assistant takes the brief field by field.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { Card, Toggle } from '@silas/ui'
import { z } from 'zod'
import { BRIEF_DAYS, coreKey, type AssistantSettings, type BriefDay } from './api.ts'
import styles from './Hub.module.css'
import { LoadLine } from './LoadLine.tsx'

const VIEW = '/v1/assistant'
/** The brief alone, read under the card's own key: the Silas page keeps the whole view at VIEW's. */
const BRIEF_KEY = ['hub', 'weekly-brief'] as const
const BriefSetting = z.object({
  settings: z.looseObject({
    brief: z.object({ on: z.boolean(), day: z.enum(BRIEF_DAYS), at: z.string() }),
  }),
})

/** The weekly brief's switch, its own name and the words beside it (#147). */
export const BRIEF_SWITCH = 'Send a weekly brief'
const DAY_NAME: Record<BriefDay, string> = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
}
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/

type Brief = AssistantSettings['brief']

export function WeeklyBriefCard() {
  const client = useCore()
  const queryClient = useQueryClient()
  const view = useQuery<Brief, CoreError>({
    queryKey: BRIEF_KEY,
    queryFn: async ({ signal }) =>
      (await client.request('GET', VIEW, BriefSetting, { signal })).settings.brief,
  })
  const save = useMutation<Brief, CoreError, Partial<Brief>>({
    mutationFn: async (brief) =>
      (await client.request('PATCH', VIEW, BriefSetting, { body: { brief } })).settings.brief,
    // Core's answer is the settings as they now are; the Silas page reads them again.
    onSuccess: async (next) => {
      queryClient.setQueryData(BRIEF_KEY, next)
      await queryClient.invalidateQueries({ queryKey: coreKey(VIEW) })
    },
  })
  const brief = view.data
  return (
    <Card title="Weekly brief">
      <LoadLine read={view} />
      {brief !== undefined && (
        <>
          <label className={styles.line}>
            <Toggle
              label={BRIEF_SWITCH}
              checked={brief.on}
              disabled={save.isPending}
              onChange={(on) => {
                save.mutate({ on })
              }}
            />
            {BRIEF_SWITCH}
          </label>
          <div className={styles.row}>
            <label className={styles.field}>
              Day
              <select
                value={brief.day}
                disabled={save.isPending}
                onChange={(e) => {
                  const day = BRIEF_DAYS.find((d) => d === e.currentTarget.value)
                  if (day !== undefined) save.mutate({ day })
                }}
              >
                {BRIEF_DAYS.map((d) => (
                  <option key={d} value={d}>
                    {DAY_NAME[d]}
                  </option>
                ))}
              </select>
            </label>
            <label className={styles.field}>
              Time
              <input
                type="time"
                value={brief.at}
                disabled={save.isPending}
                onChange={(e) => {
                  const at = e.currentTarget.value
                  if (CLOCK.test(at)) save.mutate({ at })
                }}
              />
            </label>
          </div>
          {save.error !== null && (
            <p className={styles.error} role="alert">
              Not saved: {save.error.message}
            </p>
          )}
          <p className={styles.muted}>
            Once a week at this day and time (your time zone), Silas sends one message to Telegram
            and the desktop chat: the week against your goals, the nudges, what waits for your OK,
            and next week&apos;s goals. One AI call, counted against your caps; with a cap reached
            or no Claude key, a plain summary with no AI. Skipped when the PC was off more than 2
            hours past the time.
          </p>
        </>
      )}
    </Card>
  )
}
