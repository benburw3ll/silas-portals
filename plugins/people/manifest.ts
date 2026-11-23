import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'people',
  name: 'People',
  version: '0.1.0',
  description: 'The people the owner knows, their birthdays and notes.',
  apiVersion: SDK_API_VERSION,
  // Generic words that mean this portal (#140). The owner's people and circles are its terms.
  keywords: [
    'people',
    'person',
    'birthday',
    'birthdays',
    'bday',
    'name',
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
    glyph: 'generic',
    glance: [
      { id: 'line', label: 'At a glance', shape: 'line' },
      { id: 'next', label: 'Next birthday', shape: 'due' },
      { id: 'coming', label: 'Coming up', shape: 'card' },
    ],
  },
  // The portal master (ADR-0025): no wants or nudges yet. Reads are auto and writes ask, the
  // defaults; the deletes are listed to say so.
  master: defineMaster({
    knows: {
      catalog: [
        'The people the owner knows: name, nickname, circle and how they know them',
        'Birthdays: the month and day, and the year when known',
        'Dated notes about each person, some marked as gift ideas',
      ],
    },
    may: {
      'people.remove': 'ask',
      'people.removeNote': 'ask',
      'people.removeCircle': 'ask',
    },
  }),
})
