import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'
import { z } from 'zod'

export const manifest = defineManifest({
  id: 'people',
  name: 'People',
  version: '0.1.0',
  description: 'The people the owner knows: their details, birthdays and notes.',
  apiVersion: SDK_API_VERSION,
  // Wide: the card beside the list, two columns of the 360 px body.
  sizes: { compact: { width: 400 }, wide: { width: 788, height: 800 }, tile: 1 },
  // Generic words that mean this portal (#140). The owner's people and circles are its terms.
  keywords: [
    'people',
    'person',
    'birthday',
    'birthdays',
    'bday',
    'friend',
    'friends',
    'family',
    'neighbour',
    'neighbor',
    'coworker',
  ],
  // The next birthday as a line and as a due item with no clock time, and the Coming up tile
  // (#1007): plugins/people/glance.ts builds them. The tile fills no slot until the owner picks it.
  scene: {
    glyph: 'people',
    glance: [
      { id: 'line', label: 'At a glance', shape: 'line' },
      { id: 'next', label: 'Next birthday', shape: 'due', empty: 'Add a birthday in People' },
      { id: 'coming', label: 'Coming up', shape: 'card' },
    ],
  },
  // The portal master (ADR-0025): the birthday texts' time and lead, both no goal until the owner
  // sets them, and their nudge, shipped off. Reads are auto and writes ask, the defaults; the
  // deletes are listed to say so.
  master: defineMaster({
    knows: {
      catalog: [
        'The people the owner knows: name, nickname, circle and how they know them',
        'Birthdays: the month and day, and the year when known',
        'Contact details: addresses, phones, emails, other dates and links',
        'Dated notes about each person, and gift ideas from them on request',
      ],
      // The data catalog (#106). ADR-0020 has no class for what the owner keeps about other
      // people, so it is general, as its list says. The gift ideas the job works out are read by
      // the birthday text's hook, not an action.
      data: [
        {
          name: 'people_people',
          kind: 'table',
          about: 'The people the owner knows: name, nickname, circle, how they met and birthday',
          granularity: 'latest',
          class: 'general',
          readBy: [
            'people.find',
            'people.upcoming',
            'people.get',
            'people.list',
            'people.circles',
            'people.add',
            'people.update',
            'people.remove',
          ],
        },
        {
          name: 'people_circles',
          kind: 'table',
          about: 'The circles people are grouped in, such as Family or Work',
          granularity: 'latest',
          class: 'general',
          readBy: [
            'people.find',
            'people.get',
            'people.list',
            'people.circles',
            'people.setCircle',
            'people.removeCircle',
          ],
        },
        {
          name: 'people_details',
          kind: 'table',
          about: "A person's contact details: addresses, phones, emails, other dates and links",
          granularity: 'latest',
          class: 'general',
          readBy: ['people.get', 'people.setDetail', 'people.removeDetail'],
        },
        {
          name: 'people_notes',
          kind: 'table',
          about: 'Dated notes about a person, such as something they said, like or want',
          granularity: 'moment',
          class: 'general',
          readBy: [
            'people.find',
            'people.get',
            'people.note',
            'people.removeNote',
            'people.giftIdeas',
          ],
        },
        {
          name: 'people_gift_ideas',
          kind: 'table',
          about: 'Gift ideas worked out ahead of a birthday text, one row per person and day',
          granularity: 'day',
          class: 'general',
          readBy: [],
        },
      ],
    },
    wants: z.object({
      textAt: z
        .string()
        .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
        .nullable()
        .default(null)
        .describe('Send birthday texts at'),
      daysAhead: z
        .int()
        .min(1)
        .max(30)
        .nullable()
        .default(null)
        .describe('Also text this many days before a birthday'),
    }),
    nudges: [
      // The text comes from the portal at send time (knows.nudgeText, server/remind.ts): today's
      // birthdays and those `daysAhead` away; `text` is its fallback. One message with sound, and
      // a day-long window so a Snooze can bring it back the same day. No light.
      {
        name: 'people.birthdays',
        title: 'Birthdays',
        description:
          'Texts whose birthday is today, and whose is the days ahead you set, at the time you set; nothing on a day with none.',
        text: 'A birthday is coming up. /people shows who.',
        startAt: { want: 'textAt' },
        ladder: [{ kind: 'message', afterMinutes: 0 }],
        window: 720,
      },
    ],
    may: {
      'people.remove': 'ask',
      'people.removeNote': 'ask',
      'people.removeCircle': 'ask',
      'people.removeDetail': 'ask',
    },
    // No outcome counts: most days have nothing to say, which is no dodge worth learning from.
    learns: { memory: false, outcomes: [] },
  }),
})
