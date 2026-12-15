import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'

export const manifest = defineManifest({
  id: 'ring',
  name: 'Ring',
  version: '0.1.0',
  description:
    'Ring doorbell: the latest snapshot, recent events and their clips, live view over WebRTC, and doorbell, person and motion alerts.',
  apiVersion: SDK_API_VERSION,
  // Wide: the large live view, 640 px.
  sizes: { compact: { width: 380 }, wide: { width: 680, height: 800 }, tile: 1 },
  // Its own line first (#1272, server/line.ts), where the free line stood, so a new tile still
  // opens on it: the day's events, else when the last one was, so a quiet day isn't "No camera
  // events." on the rail. Then the latest still (#388), built by plugins/ring/glance.ts.
  scene: {
    glyph: 'door',
    glance: [
      { id: 'line', label: 'At a glance', shape: 'line' },
      { id: 'still', label: 'Latest still', shape: 'still' },
    ],
  },
  keywords: ['doorbell', 'door', 'camera', 'snapshot', 'motion', 'live view', 'visitor', 'package'],
  experimental:
    'Ring has no public API: this plugin uses ring-client-api, an unofficial client, which can stop working whenever Ring changes theirs.',
  // Hue's actions its default automation calls and lists rooms from (#160), through core only.
  uses: ['hue.lightFor', 'hue.rooms'],
  // The portal master (ADR-0025): no goals or nudges shipped, and its one automation ships off;
  // reads are auto and writes ask, until the owner says otherwise.
  master: defineMaster({
    // The data catalog (#106): the snapshots and clips are pictures and video: media. The
    // cameras, the events and the connection are general, and so is their copy on the shared
    // timeline (#105, #1402): moments and day counts by camera id, never a name or a picture.
    knows: {
      data: [
        {
          name: 'ring.ding',
          kind: 'event',
          about: 'A doorbell ring, at its time, by the camera id',
          unit: 'count',
          granularity: 'moment',
          class: 'general',
          readBy: [],
        },
        {
          name: 'ring.person',
          kind: 'event',
          about: 'Motion where Ring saw a person, at its time, by the camera id',
          unit: 'count',
          granularity: 'moment',
          class: 'general',
          readBy: [],
        },
        {
          name: 'ring.motion',
          kind: 'event',
          about: 'Other motion (a car, an animal), at its time, by the camera id',
          unit: 'count',
          granularity: 'moment',
          class: 'general',
          readBy: [],
        },
        {
          name: 'ring.dings',
          kind: 'metric',
          about:
            "A camera's doorbell rings on a day it had any event, by its id; kept past 90 days",
          unit: 'count',
          granularity: 'day',
          class: 'general',
          readBy: [],
        },
        {
          name: 'ring.persons',
          kind: 'metric',
          about:
            "A camera's person sightings on a day it had any event, by its id; kept past 90 days",
          unit: 'count',
          granularity: 'day',
          class: 'general',
          readBy: [],
        },
        {
          name: 'ring.motions',
          kind: 'metric',
          about: "A camera's other motion on a day it had any event, by its id; kept past 90 days",
          unit: 'count',
          granularity: 'day',
          class: 'general',
          readBy: [],
        },
        {
          name: 'ring_cameras',
          kind: 'table',
          about: 'The Ring cameras in order: name, model and battery',
          granularity: 'latest',
          class: 'general',
          readBy: ['ring.events', 'ring.snapshot', 'ring.dashboard', 'ring.takeSnapshot'],
        },
        {
          name: 'ring_events',
          kind: 'table',
          about: 'Doorbell rings and motion events: camera, kind, detection and time, kept 90 days',
          granularity: 'moment',
          class: 'general',
          readBy: ['ring.events', 'ring.dashboard'],
        },
        {
          name: 'ring_snapshots',
          kind: 'table',
          about: "Each camera's latest snapshot: the stored picture and when it was taken",
          granularity: 'latest',
          class: 'media',
          readBy: ['ring.snapshot', 'ring.dashboard', 'ring.image', 'ring.takeSnapshot'],
        },
        {
          name: 'ring_clips',
          kind: 'table',
          about: "Each event's recorded video clip, stored once it is fetched",
          granularity: 'moment',
          class: 'media',
          readBy: ['ring.clip'],
        },
        {
          name: 'ring_state',
          kind: 'table',
          about: 'The connection to Ring: its state, since when, its message and the last read',
          granularity: 'latest',
          class: 'general',
          readBy: ['ring.dashboard'],
        },
      ],
    },
  }),
})
