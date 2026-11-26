// People's public contract: what its widget, Silas and HTTP callers see. The people the owner
// knows: a name, a circle, how the owner knows them, a birthday (a month and a day, the year only
// when known) and dated notes. No server code here, so the widget imports it too. Names are
// public: renaming one later needs an alias. Silas picks its tools by their descriptions.
import { defineAction, defineEvent, EventId } from '@silas/sdk'
import { z } from 'zod'

// ---------------------------------------------------------------------------------------------
// Limits

export const MAX_NAME_CHARS = 80
export const MAX_NICKNAME_CHARS = 40
export const MAX_CIRCLE_NAME_CHARS = 40
export const MAX_HOW_MET_CHARS = 200
export const MAX_NOTE_CHARS = 500
export const MAX_QUERY_CHARS = 80
/** `people.find` answers at most this many people. */
export const FIND_LIMIT = 10
/** A hit's snippet: the matching note, cut to this length. */
export const SNIPPET_CHARS = 120
/** `people.get` answers at most this many notes, newest first. */
export const MAX_NOTES_SHOWN = 50
/** `people.upcoming` looks this far ahead unless asked otherwise. */
export const DEFAULT_UPCOMING_DAYS = 30
/** The most people one `people.import` call takes. */
export const MAX_IMPORT_PEOPLE = 2000

// ---------------------------------------------------------------------------------------------
// Shapes

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const
const leap = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0

/**
 * A birthday is a month and a day, with the year only when the owner knows it: never a date with
 * an invented year. 29 February is a real birthday; with a year, that year must have one.
 */
export const Birthday = z
  .object({
    month: z.int().min(1).max(12).describe('The month, 1 for January to 12 for December.'),
    day: z.int().min(1).max(31).describe('The day of the month.'),
    year: z
      .int()
      .min(1900)
      .max(2200)
      .nullable()
      .describe('The year they were born, or null when the owner does not know it.'),
  })
  .refine((b) => b.day <= (DAYS_IN_MONTH[b.month - 1] ?? 0), {
    message: 'That month has no such day.',
    path: ['day'],
  })
  .refine((b) => !(b.month === 2 && b.day === 29 && b.year !== null && !leap(b.year)), {
    message: 'That year has no 29 February.',
    path: ['year'],
  })
export type Birthday = z.infer<typeof Birthday>

/**
 * The same, for an input: the year may be left out, which the server reads as null. No transform
 * here, so the shape stays a plain JSON schema for Silas's tools.
 */
export const BirthdayInput = z
  .object({
    month: z.int().min(1).max(12).describe('The month, 1 for January to 12 for December.'),
    day: z.int().min(1).max(31).describe('The day of the month.'),
    year: z
      .int()
      .min(1900)
      .max(2200)
      .nullable()
      .optional()
      .describe('The year they were born. Leave it out when the owner did not say it.'),
  })
  .refine((b) => b.day <= (DAYS_IN_MONTH[b.month - 1] ?? 0), {
    message: 'That month has no such day.',
    path: ['day'],
  })
  .refine((b) => !(b.month === 2 && b.day === 29 && typeof b.year === 'number' && !leap(b.year)), {
    message: 'That year has no 29 February.',
    path: ['year'],
  })
export type BirthdayInput = z.infer<typeof BirthdayInput>

/** Where a person came from: the body, Silas, the `/people` command or a contacts file. */
export const PERSON_SOURCES = ['widget', 'silas', 'telegram', 'import'] as const
export type PersonSource = (typeof PERSON_SOURCES)[number]

/**
 * Every note is a plain `note` since #1125: `gift` is history, kept so an older reader of the
 * event still parses (rule 9). Gift ideas come on request from the notes (`people.giftIdeas`).
 */
export const NOTE_KINDS = ['note', 'gift'] as const
export type NoteKind = (typeof NOTE_KINDS)[number]

/** The longest detail value, and the longest label. */
export const MAX_DETAIL_CHARS = 500
export const MAX_DETAIL_LABEL_CHARS = 40
/** The most details one person keeps. */
export const MAX_DETAILS = 50
/** The most details one contact card brings in. */
export const MAX_IMPORT_DETAILS = 10
/** The most gift ideas one `people.giftIdeas` call answers, and how many it answers unasked. */
export const MAX_GIFT_IDEAS = 5
export const DEFAULT_GIFT_IDEAS = 3
/** The longest gift idea, one line. */
export const GIFT_IDEA_CHARS = 80

/**
 * A detail's kind (#1126), in the order the card groups them: an address keeps its lines, a date
 * is YYYY-MM-DD or --MM-DD (a day without a year), a link is a web address, other is free text.
 */
export const DETAIL_KINDS = ['address', 'phone', 'email', 'date', 'link', 'other'] as const
export type DetailKind = (typeof DETAIL_KINDS)[number]

/** One of a person's details: the owner's personal data, never in an event, a log or a nudge. */
export const Detail = z.object({
  id: z.string(),
  personId: z.string(),
  kind: z.enum(DETAIL_KINDS),
  /** The owner's word, such as "Home", "Work" or "Anniversary"; null for none. */
  label: z.string().nullable(),
  value: z.string(),
  sort: z.int(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
})
export type Detail = z.infer<typeof Detail>

/** A circle is how the owner groups people (Family, Friends, Work). A text label, never a colour. */
export const Circle = z.object({
  id: z.string(),
  name: z.string(),
  sort: z.int(),
  count: z.int().min(0).describe('How many people are in it, archived people left out.'),
})
export type Circle = z.infer<typeof Circle>

/** One person, without their notes. */
export const Person = z.object({
  id: z.string(),
  name: z.string(),
  nickname: z.string().nullable(),
  circleId: z.string().nullable(),
  /** The circle's name, or null for a person in no circle. */
  circle: z.string().nullable(),
  /** Where and how the owner knows them. */
  howMet: z.string().nullable(),
  metOn: z.iso.date().nullable(),
  birthday: Birthday.nullable(),
  /** Whether this person's birthday is in the birthday texts. */
  remind: z.boolean(),
  source: z.enum(PERSON_SOURCES),
  /** Set for an archived person: kept, hidden from the lists, never in a text. */
  archivedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
})
export type Person = z.infer<typeof Person>

export const Note = z.object({
  id: z.string(),
  personId: z.string(),
  text: z.string(),
  kind: z.enum(NOTE_KINDS),
  /** The owner's day it was written on. */
  day: z.iso.date(),
  createdAt: z.iso.datetime(),
})
export type Note = z.infer<typeof Note>

/** One person with their details, by kind and then `sort`, and their notes, newest first. */
export const PersonCard = Person.extend({
  details: z.array(Detail).max(MAX_DETAILS),
  notes: z.array(Note).max(MAX_NOTES_SHOWN),
  /** Every note the person has, which may be more than `notes` holds. */
  noteCount: z.int().min(0),
})
export type PersonCard = z.infer<typeof PersonCard>

/** Where a search matched, best first: a name or nickname, then the circle or how they met, then a note. */
export const MATCH_FIELDS = ['name', 'nickname', 'circle', 'howMet', 'note'] as const
export type MatchField = (typeof MATCH_FIELDS)[number]

export const PersonHit = z.object({
  id: z.string(),
  name: z.string(),
  nickname: z.string().nullable(),
  circle: z.string().nullable(),
  howMet: z.string().nullable(),
  birthday: Birthday.nullable(),
  matched: z.enum(MATCH_FIELDS),
  /** The note that matched, cut to SNIPPET_CHARS; null when the match was not in a note. */
  snippet: z.string().nullable(),
})
export type PersonHit = z.infer<typeof PersonHit>

export const UpcomingBirthday = z.object({
  personId: z.string(),
  name: z.string(),
  /** The day it falls on: 28 February for a 29 February birthday in a year without one. */
  on: z.iso.date(),
  inDays: z.int().min(0),
  /** The age they turn that day; null without a year. */
  turns: z.int().min(0).nullable(),
})
export type UpcomingBirthday = z.infer<typeof UpcomingBirthday>

/** When the birthday texts go out, from the owner's wants; null for one that is not set. */
export const BirthdayTexts = z.object({
  at: z.string().nullable().describe('The time of day the texts go out, HH:MM.'),
  daysAhead: z.int().nullable().describe('How many days before a birthday the early text goes.'),
})
export type BirthdayTexts = z.infer<typeof BirthdayTexts>

// Inputs shared by add and update. A blank name isn't refused here: it reaches the store, which
// answers "A person needs a name." at every door, as To-do does a blank title (#1207).
const name = z.string().trim().max(MAX_NAME_CHARS)
const nickname = z.string().trim().min(1).max(MAX_NICKNAME_CHARS)
const circleName = z.string().trim().min(1).max(MAX_CIRCLE_NAME_CHARS)
const howMet = z.string().trim().min(1).max(MAX_HOW_MET_CHARS)
const noteText = z.string().trim().min(1).max(MAX_NOTE_CHARS)
const personId = z.string().min(1).max(64)

// ---------------------------------------------------------------------------------------------
// Reads

export const find = defineAction({
  name: 'people.find',
  label: 'Find a person',
  description:
    'Finds people the owner knows by any words they remember: a name, a nickname, a circle, where or how they met, or something from a note. Use it for "what was the name of…" and "who was the…" questions; the owner may remember only a place, a job or a detail, so pass those words. Returns up to 10 people, best match first, each with where it matched. Call people_get with a hit\'s id for their notes.',
  outside: true,
  input: z.object({
    query: z
      .string()
      .trim()
      .min(1)
      .max(MAX_QUERY_CHARS)
      .describe(
        'The words the owner remembers, in any order: "barista café", "climbing", a first name. Each word matches the start of a word.',
      ),
    archived: z.boolean().default(false).describe('Also look among archived people.'),
  }),
  output: z.object({ hits: z.array(PersonHit).max(FIND_LIMIT) }),
})

export const get = defineAction({
  name: 'people.get',
  label: 'Show a person',
  description:
    'Returns one person by id with everything kept about them: circle, how the owner knows them, birthday, their contact details (addresses, phones, emails, other dates, links) and their notes, newest first. Use it after people_find or people_list, when the owner asks what they noted about someone, where someone lives or how to reach them. For gift ideas, call people_giftIdeas.',
  outside: true,
  input: z.object({ id: personId.describe("The person's id, from people_find or people_list.") }),
  output: PersonCard,
})

export const list = defineAction({
  name: 'people.list',
  label: 'List people',
  description:
    'Lists everyone the owner keeps, by name, without their notes: circle, how the owner knows them and birthday. Pass a circle to list only the people in it ("who is in Family"). To find one person from a detail, call people_find instead.',
  outside: true,
  input: z.object({
    circle: circleName.optional().describe("Only the people in this circle, by the circle's name."),
    archived: z.boolean().default(false).describe('Also list archived people.'),
  }),
  output: z.object({
    people: z.array(Person),
    /** The owner's day, so the body counts days the way the server does. */
    today: z.iso.date(),
    at: z.iso.datetime(),
  }),
})

export const upcoming = defineAction({
  name: 'people.upcoming',
  label: 'Upcoming birthdays',
  description:
    "Returns the birthdays coming up, today's first: who, the day, how many days away and the age they turn when the year is known. Use it when the owner asks whose birthday is next, coming up, this week or this month. It also says when the birthday texts go out.",
  outside: true,
  input: z.object({
    days: z
      .int()
      .min(1)
      .max(366)
      .default(DEFAULT_UPCOMING_DAYS)
      .describe('How many days ahead to look: 7 for this week, 366 for every next birthday.'),
  }),
  output: z.object({
    today: z.iso.date(),
    birthdays: z.array(UpcomingBirthday),
    texts: BirthdayTexts,
  }),
})

export const circles = defineAction({
  name: 'people.circles',
  label: 'List circles',
  description:
    'Lists the circles the owner groups people in, such as Family or Work, each with how many people it holds, and how many people are in no circle.',
  input: z.object({}),
  output: z.object({
    circles: z.array(Circle),
    noCircle: z.int().min(0).describe('How many people are in no circle.'),
  }),
})

// ---------------------------------------------------------------------------------------------
// Writes: every one ships as `ask`, so Silas shows what it will save and waits for the owner.

export const add = defineAction({
  name: 'people.add',
  label: 'Add a person',
  description:
    'Adds a person the owner knows: a name, and whatever else the owner said, such as how they met, a circle, a birthday or a first note. Returns the person. Use it when the owner says to remember someone they met. Only the name is needed; never ask for the rest. Call people_find first when the person may already be there.',
  input: z.object({
    name: name.describe('Their name as the owner says it.'),
    nickname: nickname.optional().describe('What the owner calls them, when it differs.'),
    circle: circleName
      .optional()
      .describe('The circle they belong in, by name. A name that is not a circle yet makes one.'),
    howMet: howMet
      .optional()
      .describe(
        'Where and how the owner knows them, in the owner\'s words: "Barista at the café on the corner, mornings".',
      ),
    metOn: z.iso.date().optional().describe('The day the owner met them, when they said it.'),
    birthday: BirthdayInput.optional().describe(
      'Their birthday: the month and the day, and the year only when the owner said it.',
    ),
    note: noteText.optional().describe('A first note about them.'),
  }),
  output: Person,
  mutates: true,
})

export const update = defineAction({
  name: 'people.update',
  label: 'Change a person',
  description:
    'Changes what is kept about one person: their name, nickname, circle, how the owner knows them, the day they met, their birthday, whether their birthday is in the texts, or whether they are archived. Pass only what changes; null clears a field. Returns the person. Get the id from people_find first.',
  outside: true,
  input: z.object({
    id: personId.describe("The person's id, from people_find or people_list."),
    name: name.optional().describe('A new name.'),
    nickname: nickname.nullable().optional().describe('A new nickname; null clears it.'),
    circle: circleName
      .nullable()
      .optional()
      .describe('The circle to move them to, by name (a new name makes one); null for no circle.'),
    howMet: howMet
      .nullable()
      .optional()
      .describe('Where and how the owner knows them; null clears it.'),
    metOn: z.iso.date().nullable().optional().describe('The day they met; null clears it.'),
    birthday: BirthdayInput.nullable()
      .optional()
      .describe('Their birthday, a month and a day with the year when known; null clears it.'),
    remind: z
      .boolean()
      .optional()
      .describe("Whether this person's birthday is in the birthday texts."),
    archived: z
      .boolean()
      .optional()
      .describe(
        'True keeps them but hides them from the lists and the texts; false brings them back.',
      ),
  }),
  output: Person,
  mutates: true,
})

export const note = defineAction({
  name: 'people.note',
  label: 'Note about a person',
  description:
    'Saves a dated note about one person, such as something they said, like or want. Returns the note. Get the id from people_find first. Gift ideas come from the notes later, with people_giftIdeas.',
  input: z.object({
    personId: personId.describe("The person's id, from people_find or people_list."),
    text: noteText.describe("The note, in the owner's words."),
    gift: z.boolean().optional().describe('No longer used: every note is a plain note.'),
  }),
  output: Note,
  mutates: true,
})

export const giftIdeas = defineAction({
  name: 'people.giftIdeas',
  label: 'Gift ideas',
  description:
    'Gift ideas for one person, from what the owner noted about them. Use it when the owner asks for gift ideas or what to get someone ("gift ideas for Person A"). Get the id from people_find first. In a chat it returns the notes\' text in `notes` for you to suggest from; from the People body it returns `ideas`. A person with no notes gets none.',
  outside: true,
  input: z.object({
    personId: personId.describe("The person's id, from people_find or people_list."),
    count: z
      .int()
      .min(1)
      .max(MAX_GIFT_IDEAS)
      .default(DEFAULT_GIFT_IDEAS)
      .describe('How many ideas, 1 to 5.'),
  }),
  output: z.object({
    ideas: z.array(z.string().max(GIFT_IDEA_CHARS)).max(MAX_GIFT_IDEAS),
    /** How many notes the ideas came from. */
    from: z.int().min(0),
    /** Why there are no ideas, in plain words: no notes, a cap reached, Claude down. */
    reason: z.string().optional(),
    /**
     * The notes' text, newest first, when this call may not use AI (a Silas turn, #138): Silas
     * suggests from them itself.
     */
    notes: z.array(z.string()).optional(),
  }),
})

/** A detail's value and label as an input; the server checks what each kind needs. */
const detailValue = z.string().trim().min(1).max(MAX_DETAIL_CHARS)
const detailLabel = z.string().trim().min(1).max(MAX_DETAIL_LABEL_CHARS)

export const setDetail = defineAction({
  name: 'people.setDetail',
  label: 'Save a contact detail',
  description:
    'Adds a contact detail to one person, or changes one: an address, a phone, an email, another date (an anniversary), a link or other text, with the owner\'s label ("Home", "Work"). Pass an id from people_get to change that detail; leave it out to add one. Returns the detail. Get the person\'s id from people_find first.',
  input: z.object({
    personId: personId.describe("The person's id, from people_find or people_list."),
    id: z
      .string()
      .min(1)
      .max(64)
      .optional()
      .describe('The detail to change, by its id from people_get. Leave it out to add one.'),
    kind: z.enum(DETAIL_KINDS).describe('What the detail is.'),
    label: detailLabel
      .nullable()
      .optional()
      .describe('The owner\'s word for it, such as "Home", "Work" or "Anniversary".'),
    value: detailValue.describe(
      'The detail itself. An address may hold several lines; an email needs an @; a date is YYYY-MM-DD, or --MM-DD without a year.',
    ),
  }),
  output: Detail,
  mutates: true,
})

export const removeDetail = defineAction({
  name: 'people.removeDetail',
  label: 'Delete a contact detail',
  description:
    "Deletes one of a person's contact details for good. Get the detail's id from people_get. Returns whether one was deleted.",
  input: z.object({
    id: z.string().min(1).max(64).describe("The detail's id, from people_get."),
  }),
  output: z.object({ removed: z.boolean() }),
  mutates: true,
  risk: 'delete',
})

export const removeNote = defineAction({
  name: 'people.removeNote',
  label: 'Delete a note',
  description:
    "Deletes one note about a person for good. Get the note's id from people_get. Returns whether one was deleted.",
  input: z.object({
    noteId: z.string().min(1).max(64).describe("The note's id, from people_get."),
  }),
  output: z.object({ removed: z.boolean() }),
  mutates: true,
  risk: 'delete',
})

export const remove = defineAction({
  name: 'people.remove',
  label: 'Delete a person',
  description:
    'Deletes one person and every note about them for good. To keep them but hide them, call people_update with archived true instead. Returns whether one was deleted and how many notes went with them.',
  input: z.object({ id: personId.describe("The person's id, from people_find or people_list.") }),
  output: z.object({ removed: z.boolean(), notes: z.int().min(0) }),
  mutates: true,
  risk: 'delete',
})

export const setCircle = defineAction({
  name: 'people.setCircle',
  label: 'Set a circle',
  description:
    'Makes a circle to group people in, or renames one. Pass a name alone to make it; pass the id of a circle from people_circles with a name to rename it. Returns the circle.',
  input: z.object({
    id: z
      .string()
      .min(1)
      .max(64)
      .optional()
      .describe('The circle to rename, by its id from people_circles. Leave it out to make one.'),
    name: circleName.describe("The circle's name, such as Family, Friends or Work."),
  }),
  output: Circle,
  mutates: true,
})

export const removeCircle = defineAction({
  name: 'people.removeCircle',
  label: 'Delete a circle',
  description:
    'Deletes a circle. The people in it stay, in no circle. Get the id from people_circles. Returns whether one was deleted.',
  input: z.object({
    id: z.string().min(1).max(64).describe("The circle's id, from people_circles."),
  }),
  output: z.object({ removed: z.boolean() }),
  mutates: true,
  risk: 'delete',
})

/** One detail read from a contact card (#1129): the server checks it as people.setDetail does. */
export const ImportDetail = z.object({
  kind: z.enum(DETAIL_KINDS),
  label: detailLabel.nullable().optional(),
  value: detailValue,
})
export type ImportDetail = z.infer<typeof ImportDetail>

/**
 * One person read from a contacts file in the body: a name, and a nickname, a birthday and their
 * details when the card had them and the owner left "Bring their details" on.
 */
export const ImportPerson = z.object({
  name: name.min(1),
  nickname: nickname.nullable().optional(),
  birthday: BirthdayInput.nullable().optional(),
  details: z.array(ImportDetail).max(MAX_IMPORT_DETAILS).optional(),
})
export type ImportPerson = z.infer<typeof ImportPerson>

export const importPeople = defineAction({
  name: 'people.import',
  label: 'Import from a contacts file',
  description:
    'Adds the people the owner ticked from a contacts file read in the People body: names, nicknames, birthdays and, when the owner chose, their contact details. A name that is exactly one person already here only fills a birthday or nickname that person lacks, and adds a detail only when they have none of the same kind and value. Returns how many were added, filled and skipped.',
  input: z.object({
    people: z
      .array(ImportPerson)
      .min(1)
      .max(MAX_IMPORT_PEOPLE)
      .describe(
        'The ticked people: a name each, with a nickname and a birthday when the file had them.',
      ),
  }),
  output: z.object({
    added: z.int().min(0),
    filled: z.int().min(0),
    skipped: z.int().min(0),
  }),
  mutates: true,
  tool: false,
  automatable: false,
})

// ---------------------------------------------------------------------------------------------
// Events

/** For the portal's own widget: something changed, load again. */
export const updated = defineEvent({
  topic: 'people.updated',
  description: 'Sent when a person, a note, a detail or a circle changes.',
  payload: z.object({ at: z.iso.datetime() }),
})

// Named events (ADR-0026): ids, switches, enums and times only, never a name or a note.
export const added = defineEvent({
  topic: 'people.added',
  description:
    'Sent when a person is added: who by id, whether a birthday came with them, and from where.',
  payload: z.object({
    personId: EventId,
    hasBirthday: z.boolean(),
    source: z.enum(PERSON_SOURCES),
    at: z.iso.datetime(),
  }),
  retain: false,
})

export const noted = defineEvent({
  topic: 'people.noted',
  description: 'Sent when a note is saved about a person: the person and note by id, and its kind.',
  payload: z.object({
    personId: EventId,
    noteId: EventId,
    kind: z.enum(NOTE_KINDS),
    at: z.iso.datetime(),
  }),
  retain: false,
})
