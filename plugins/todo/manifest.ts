import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'
import { DAILY_TURNS_AT } from './contract.ts'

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
  // Never a word another portal owns.
  // "going to start ..." and "done" are how the owner opens and closes an untimed block by chat.
  // "shopping list" brings the shopping list's tools (#1388). "daily" and "routine" bring the Daily
  // list's (#1473); its items' titles come from `terms`, so "did Item A" finds To-do too.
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
    'daily',
    'routine',
  ],
  // The light automations (server/automations.ts, shipped off) set a room through the lights
  // portal when a block or a break starts, and list its rooms for their room setting.
  // The shopping list (#983) reads its prices from Deals and asks Deals to look up the rest; a
  // Deals look-up that ends makes the list read its prices again. Nothing of Amazon's since
  // ADR-0091: no basket, no order ticks a line.
  // A Daily item's red light (#1475, ADR-0094): the body lists the colour bulbs (hue.lights) and
  // sets, moves, clears and removes the owner's goals of the todo.daily nudge through core's owner
  // actions, only from the owner's clicks; it reads the goals back with nudges.list. It never
  // locks a light itself.
  uses: [
    'hue.apply',
    'hue.rooms',
    'hue.lights',
    'deals.compare',
    'deals.findMany',
    'nudges.setLight',
    'nudges.setTime',
    'nudges.clearLight',
    'nudges.setBack',
    'nudges.allowLock',
    'nudges.list',
    'nudges.removeGoal',
  ],
  listens: ['deals.huntDone'],
  // Its face in the desktop scene (#388): `card` is the widget's own card (ADR-0032), the four
  // numbers drawn by ui/index.tsx's `cards.card`, and comes first of the views it declares;
  // `line` is its own line on the console's rail (#1042), so a list with open tasks never reads
  // "No data yet"; `now` (what is on now or next) is the one `due` view, which the console's
  // strip finds by its shape. Both are built in ../glance.ts.
  scene: {
    glyph: 'hourglass',
    glance: [
      { id: 'card', label: 'Overview', shape: 'card' },
      { id: 'line', label: 'At a glance', shape: 'line', empty: 'Add a task in To-do' },
      { id: 'now', label: 'Now', shape: 'due', empty: 'Add a task in To-do' },
    ],
  },
  // The portal master (ADR-0025): no goals; three nudges, all shipped off: the light cue at a
  // timer's end, a message naming a room left alone (#1097), and a Daily item's deadline, whose
  // goals are the owner's alone (#1475); reads auto, writes ask until the owner says otherwise.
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
        'The Daily list: a few things done every day, apart from the tasks, ticked once a Daily day (it turns at 04:00)',
      ],
      // The data catalog (#106): the list, its timers, notes and shopping are general; the kept
      // room photos are pictures: media. Its count on the shared timeline (#105) is general too.
      data: [
        {
          name: 'todo.done',
          kind: 'metric',
          about:
            'Tasks done and Daily items ticked each day from the first task on, 0 on a quiet day',
          unit: 'count',
          granularity: 'day',
          class: 'general',
          readBy: [],
          notice: { label: 'tasks finished', role: 'both', better: 'higher' },
        },
        {
          name: 'todo_tasks',
          kind: 'table',
          about: 'Tasks, open, done and dropped: title, area, room, day, timer length and repeat',
          granularity: 'moment',
          class: 'general',
          readBy: [
            'todo.board',
            'todo.next',
            'todo.days',
            'todo.areas',
            'todo.patterns',
            'todo.history',
            'todo.review',
            'todo.rooms',
            'todo.add',
            'todo.addMany',
            'todo.update',
            'todo.done',
            'todo.reopen',
            'todo.plan',
            'todo.settle',
            'todo.skip',
            'todo.remove',
            'todo.suggestionAdd',
            'todo.start',
            'todo.tasks',
            'todo.taskDue',
            'todo.today',
          ],
        },
        {
          name: 'todo_areas',
          kind: 'table',
          about: 'To-do areas: name, colour and block length',
          granularity: 'latest',
          class: 'general',
          readBy: [
            'todo.board',
            'todo.areas',
            'todo.patterns',
            'todo.review',
            'todo.setArea',
            'todo.removeArea',
          ],
        },
        {
          name: 'todo_rooms',
          kind: 'table',
          about: "The rooms of the owner's home, in order, and when each was last named as quiet",
          granularity: 'latest',
          class: 'general',
          readBy: [
            'todo.rooms',
            'todo.setRooms',
            'todo.renameRoom',
            'todo.suggestion',
            'todo.roomPhotos',
          ],
        },
        {
          name: 'todo_sessions',
          kind: 'table',
          about:
            'Every timed block, work or break: its task, planned and real length, and how it ended',
          granularity: 'moment',
          class: 'general',
          readBy: [
            'todo.next',
            'todo.patterns',
            'todo.history',
            'todo.start',
            'todo.takeBreak',
            'todo.stop',
            'todo.pause',
            'todo.resume',
            'todo.extend',
            'todo.closeDay',
          ],
        },
        {
          name: 'todo_days',
          kind: 'table',
          about: 'The days the owner closed out',
          granularity: 'day',
          class: 'general',
          readBy: ['todo.closeDay'],
        },
        {
          name: 'todo_settings',
          kind: 'table',
          about: "The timer's defaults, the most blocks a day and the muted finding kinds",
          granularity: 'latest',
          class: 'general',
          readBy: ['todo.setSettings'],
        },
        {
          name: 'todo_notes',
          kind: 'table',
          about: 'Notes on how the owner works best',
          granularity: 'latest',
          class: 'general',
          readBy: ['todo.patterns', 'todo.notes', 'todo.remember', 'todo.forget'],
        },
        {
          name: 'todo_insights',
          kind: 'table',
          about: 'The "what am I missing" read-outs the owner asked for',
          granularity: 'moment',
          class: 'general',
          readBy: ['todo.insights'],
        },
        {
          name: 'todo_shopping',
          kind: 'table',
          about: 'The shopping list: what to buy, how many, a note, and what was bought',
          granularity: 'moment',
          class: 'general',
          readBy: [
            'todo.shopping',
            'todo.shopPrices',
            'todo.shopAdd',
            'todo.shopBought',
            'todo.shopRemove',
          ],
        },
        {
          name: 'todo_daily',
          kind: 'table',
          about: 'The Daily list: things done every day, apart from the tasks; kept when taken off',
          granularity: 'latest',
          class: 'general',
          readBy: [
            'todo.board',
            'todo.daily',
            'todo.dailyTick',
            'todo.dailySet',
            'todo.dailyRemove',
            'todo.dailyItems',
            'todo.dailyDue',
          ],
        },
        {
          name: 'todo_daily_ticks',
          kind: 'table',
          about: 'Each Daily item ticked on a Daily day (it turns at 04:00), and when',
          granularity: 'day',
          class: 'general',
          readBy: ['todo.board', 'todo.daily', 'todo.dailyTick', 'todo.dailyDue'],
        },
        {
          name: 'todo_suggestions',
          kind: 'table',
          about:
            "A list worked out from a room's photo: its tasks, tips and room, before any is added",
          granularity: 'moment',
          class: 'general',
          readBy: [
            'todo.suggestion',
            'todo.suggestionEdit',
            'todo.suggestionAdd',
            'todo.roomPhotos',
          ],
        },
        {
          name: 'todo_room_photos',
          kind: 'table',
          about: 'Kept photos of rooms: the stored picture, its room, day, type and size',
          granularity: 'moment',
          class: 'media',
          readBy: [
            'todo.roomPhotos',
            'todo.roomPhoto',
            'todo.placeRoomPhoto',
            'todo.removeRoomPhoto',
          ],
        },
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
      // A Daily item's red light (#1475, ADR-0094): one run per goal the owner sets on an item
      // (its key is the item's id), started at the goal's time unless goalMet says the item is
      // done that Daily day. It holds the goal's bulb red until todo.dailyDone names the item, or
      // lets go when the Daily day turns at 04:00. To-do ships no goal: nothing turns red until
      // the owner presses Set on a row.
      {
        name: 'todo.daily',
        title: "A Daily item's deadline",
        description:
          'Holds a bulb red from the time the owner set on a Daily item until the item is ticked.',
        // Never sent: the ladder holds a light only.
        text: 'A Daily item is not done yet.',
        ownerGoals: true,
        dayTurnsAt: DAILY_TURNS_AT,
        ladder: [{ kind: 'lock', afterMinutes: 0 }],
        window: 'untilDayEnd',
        resolveOn: { topic: 'todo.dailyDone', key: 'itemId' },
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
      'todo.dailyRemove': 'ask',
    },
    learns: { memory: true, outcomes: ['todo.timeUpCue', 'todo.quietRoom', 'todo.daily'] },
  }),
})
