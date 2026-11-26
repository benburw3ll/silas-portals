import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'todo',
  name: 'To-do',
  version: '0.1.0',
  description:
    'An ADHD-friendly to-do list in categories, planned by the day with a Backlog: add tasks to a day, tell Silas what you are starting and when you are done and it times and logs it, see what you finished, work a photo of a room into a list with Silas, and patterns from what you did.',
  apiVersion: SDK_API_VERSION,
  // Wide: the week grid.
  sizes: { compact: { width: 400 }, wide: { width: 1247, height: 800 }, tile: 1 },
  // Words besides the name that mean this portal; the owner's area names come from `terms`.
  // Never a word another portal owns (Presence has "home").
  // "going to start ..." and "done" are how the owner opens and closes an untimed block by chat.
  // "shopping list" brings the shopping list's tools; the Amazon portal keeps "shopping" (#980).
  keywords: [
    'list',
    'task',
    'backlog',
    'chore',
    'timer',
    'do next',
    'focus',
    'todo',
    'to-do',
    'category',
    'organise',
    'organize',
    'going to start',
    'about to start',
    'starting',
    'done',
    'finished',
    'shopping list',
  ],
  // The light automations (server/automations.ts, shipped off) set a room through the lights
  // portal when a block or a break starts, and list its rooms for their room setting.
  // The shopping list (#983) reads its prices from Deals, asks Deals to look up the rest, and fills
  // the Amazon basket; a Deals look-up that ends makes the list read its prices again. An Amazon
  // order that holds what the cart sent ticks its line (#1019), its words read through amazon.order.
  uses: [
    'hue.apply',
    'hue.rooms',
    'deals.compare',
    'deals.findMany',
    'amazon.basketAdd',
    'amazon.order',
  ],
  listens: ['deals.huntDone', 'amazon.ordered'],
  // Its face in the desktop scene (#388): `card` is the widget's own card (ADR-0032), the four
  // numbers drawn by ui/index.tsx's `cards.card`, and comes first of the views it declares;
  // `line` is its own line on the console's rail (#1042), so a list with open tasks never reads
  // "No data yet"; `now` (what is on now or next) is the one `due` view, which the console's
  // strip finds by its shape. Both are built in ../glance.ts.
  scene: {
    glyph: 'hourglass',
    glance: [
      { id: 'card', label: 'Overview', shape: 'card' },
      { id: 'line', label: 'At a glance', shape: 'line' },
      { id: 'now', label: 'Now', shape: 'due' },
    ],
  },
  // The portal master (ADR-0025): no goals; two nudges, both shipped off: the light cue at a
  // timer's end, and a message naming a room left alone (#1097); reads auto, writes ask until the
  // owner says otherwise.
  master: defineMaster({
    knows: {
      catalog: [
        "The owner's to-do areas, each with a colour, and the open tasks in them",
        'The day each open task is planned for, or the Backlog: the tasks put off on no day',
        "Today's list: the tasks planned for today, the ones carried over from earlier days, and the ones done today",
        "Each task's timer length: its own, else its category's, else the default",
        'Repeating chores and the day each comes back',
        'The running timer: the task, when it started, and its length and end when it has one',
        'Every timed block, work or break, and how it ended',
        'Every past task: the ones done and the ones dropped, with their category and day',
        'A look over the list: the categories most done, most dropped, waiting, or to split or merge',
        'Notes on how the owner works best',
        'The shopping list: what to buy, how many, and what was bought',
        "The rooms of the owner's home, each task's room, and the rooms with nothing done lately",
        'Photos of the rooms, each kept with its room and the day it was taken',
        "The list being worked out from a room's photo, before anything is added",
      ],
    },
    nudges: [
      {
        name: 'todo.timeUpCue',
        title: "Time's up, with a light",
        description:
          "A breath of light when a timer you started runs out, beside the time's-up message.",
        text: "Time's up.",
        ladder: [{ kind: 'cue', afterMinutes: 0, strength: 'short' }],
        resolveOn: { topic: 'todo.timerEnded', key: 'sessionId' },
        window: 15,
      },
      {
        name: 'todo.quietRoom',
        title: 'A room left alone',
        description:
          'Names a room with nothing done in it for a while: one room a day at most, each once until something is done there.',
        text: 'A room has had nothing done in a while.',
        ladder: [{ kind: 'message', afterMinutes: 0 }],
        resolveOn: { topic: 'todo.taskDone', key: 'roomId' },
      },
    ],
    // Reads are auto and writes ask, the defaults; the deletes are listed to say so.
    may: {
      'todo.remove': 'ask',
      'todo.removeArea': 'ask',
      // It removes the rooms left out of the list.
      'todo.setRooms': 'ask',
      'todo.removeRoomPhoto': 'ask',
      'todo.forget': 'ask',
      'todo.shopRemove': 'ask',
      'todo.shopLookUp': 'ask',
      'todo.shopToAmazon': 'ask',
    },
    learns: { memory: true, outcomes: ['todo.timeUpCue', 'todo.quietRoom'] },
  }),
})
