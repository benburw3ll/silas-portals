import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'hue',
  name: 'Lights',
  version: '0.1.0',
  description:
    'Smart lights: rooms, lamps, brightness, scenes, colours and AI moods, with how long each room has been on.',
  apiVersion: SDK_API_VERSION,
  // Wide: the studio, from a 640 px body.
  sizes: { compact: { width: 380 }, wide: { width: 680, height: 800 }, tile: 1 },
  // Its own line first, the default (#1272): how many lights are on (server/glance.ts), so a home
  // with every light off isn't "No data yet". Then the Lights card (ADR-0032): every room with
  // its switch and an all-lights power button, drawn by ui/index.tsx's `cards.rooms` in a slot
  // window, which the owner picks in the hub.
  scene: {
    glyph: 'lamp',
    glance: [
      { id: 'line', label: 'At a glance', shape: 'line' },
      { id: 'rooms', label: 'Room switches', shape: 'card' },
    ],
  },
  keywords: [
    'light',
    'lamp',
    'bulb',
    'scene',
    'bright',
    'brighter',
    'brightness',
    'dim',
    'dimmer',
    'colour',
    'color',
  ],
  // Core's owner actions on light rules (ADR-0068 decision 4), which only its body calls, on the
  // owner's click: check, save, switch and delete a rule whose calls are its own actions, and
  // list them. Their `may` lives in this master, shipped at auto; Never stops them.
  uses: [
    'automations.checkOwn',
    'automations.saveOwn',
    'automations.switchOwn',
    'automations.removeOwn',
    'automations.ownFor',
    'automations.eventsFor',
  ],
  // The portal master (ADR-0025): no goals or nudges shipped, and its automations ship off;
  // reads are auto and writes ask, until the owner says otherwise.
  master: defineMaster({
    // The data catalog (#106): ids, times and the lights' own states, all general. Silas's tools
    // read the bridge live, so they name the rooms on, the nearest stored view of the lights.
    // On the shared timeline (#105, #1402): each room or zone on and off, by its id only.
    knows: {
      data: [
        {
          name: 'hue.room_on',
          kind: 'event',
          about: 'A room or zone seen turning on, at that poll, by its id',
          unit: 'count',
          granularity: 'moment',
          class: 'general',
          readBy: [],
        },
        {
          name: 'hue.room_off',
          kind: 'event',
          about: 'A room or zone turning off, when a poll saw it or Hue turned it off, by its id',
          unit: 'count',
          granularity: 'moment',
          class: 'general',
          readBy: [],
        },
        {
          name: 'hue_onsince',
          kind: 'table',
          about: 'The rooms and zones that are on, and since when',
          granularity: 'latest',
          class: 'general',
          readBy: ['hue.status', 'hue.set', 'hue.paint', 'hue.dashboard'],
        },
        {
          name: 'hue_locks',
          kind: 'table',
          about: 'Locks holding a room or lights in a colour: room, colour, fade, state and times',
          granularity: 'latest',
          class: 'general',
          readBy: ['hue.dashboard', 'hue.lights'],
        },
        {
          name: 'hue_lock_rooms',
          kind: 'table',
          about: "A locked room's lights as they were before its lock",
          granularity: 'latest',
          class: 'general',
          readBy: [],
        },
        {
          name: 'hue_after_lock',
          kind: 'table',
          about: 'The state a rule gave a locked light, put on it when its lock ends',
          granularity: 'latest',
          class: 'general',
          readBy: [],
        },
        {
          name: 'hue_room_timers',
          kind: 'table',
          about:
            "The rooms with their own timer: minutes on before they turn off, and the warning's minutes",
          granularity: 'latest',
          class: 'general',
          readBy: ['hue.roomTimers', 'hue.setRoomTimer', 'hue.dashboard'],
        },
        {
          name: 'hue_signals',
          kind: 'table',
          about:
            "Signals a rule or Silas set: the caller's key, the light or room, its colour and when it clears",
          granularity: 'latest',
          class: 'general',
          readBy: ['hue.dashboard', 'hue.signal', 'hue.clearSignal'],
        },
        {
          name: 'hue_signal_lights',
          kind: 'table',
          about:
            "A signalled light's state from before its signal, and a rule's change kept for when it clears",
          granularity: 'latest',
          class: 'general',
          readBy: ['hue.dashboard'],
        },
        {
          name: 'hue_kept_lights',
          kind: 'table',
          about: 'Saved states of lights a restore gave up on, kept for a week',
          granularity: 'latest',
          class: 'general',
          readBy: [],
        },
        {
          name: 'hue_holds',
          kind: 'table',
          about: 'Rooms an automation turned on for some minutes, and when they turn off',
          granularity: 'latest',
          class: 'general',
          readBy: [],
        },
        {
          name: 'hue_all_off',
          kind: 'table',
          about: 'The lights the all-lights switch turned off, each as it was',
          granularity: 'latest',
          class: 'general',
          readBy: ['hue.dashboard'],
        },
        {
          name: 'hue_effects',
          kind: 'table',
          about: 'Animations running in a room: effect, theme, speed, times and the lights before',
          granularity: 'latest',
          class: 'general',
          readBy: [],
        },
        {
          name: 'hue_themes',
          kind: 'table',
          about: "The owner's own light themes: name, colours, white and brightness",
          granularity: 'latest',
          class: 'general',
          readBy: ['hue.themes'],
        },
      ],
    },
  }),
})
