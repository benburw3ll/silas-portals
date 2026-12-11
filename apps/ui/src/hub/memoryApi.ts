// Every call the hub's Memory page makes (#152): core's /v1/memory routes (admins only,
// apps/core/src/http/routes/memory.ts) and the one assistant setting the page sets,
// `aboutMeConverted`, once "about me" has been turned into facts (ADR-0076, decision 8).
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { CoreError } from '@silas/sdk/client'
import { useCore } from '@silas/sdk/react'
import { z } from 'zod'
import { coreKey } from './api.ts'

export const MEMORY = '/v1/memory'

/** A fact filed under no portal (core's `GENERAL`). */
export const GENERAL = 'general'
/** The classes a fact may have (core's `MEMORY_CLASSES`); `general` is the default. */
export const MEMORY_CLASSES = ['general', 'health', 'finance', 'media'] as const
/** Where a fact came from (core's `MEMORY_SOURCES`). */
export const MEMORY_SOURCES = ['owner', 'chat', 'nudge-stats', 'weekly-review'] as const
/** Core's `MEMORY_RULES`: a fact's length and how many may be pinned. */
export const MAX_TEXT = 300
export const MAX_PINNED = 30

/**
 * A fact as GET /v1/memory answers it (core's `MemoryFact`): the stored row, with its effective
 * confidence and stale state worked out on read. Source and class are strings, so a newer core's
 * value still parses and shows as it is.
 */
export const MemoryFact = z.object({
  id: z.string(),
  text: z.string(),
  portal: z.string(),
  source: z.string(),
  confidence: z.number(),
  sensitivity: z.string(),
  createdAt: z.string(),
  lastConfirmedAt: z.string(),
  updatedAt: z.string(),
  pinned: z.boolean(),
  /** The #148 proposal it came from, if any. */
  proposal: z.number().nullable(),
  finding: z.string().nullable(),
  effectiveConfidence: z.number(),
  stale: z.boolean(),
})
export type MemoryFact = z.output<typeof MemoryFact>

const Facts = z.object({ facts: z.array(MemoryFact) })
const OneFact = z.object({ fact: MemoryFact })
const Forgot = z.object({ forgot: z.number() })

/** What the list keeps; each part left out keeps everything. */
export interface MemoryFilter {
  portal?: string
  source?: string
  pinned?: boolean
  stale?: boolean
  /** Keywords: a fact holding any of them. Blank searches nothing, so it is left out. */
  q?: string
}

/** GET /v1/memory with the filter as its query. */
export function memoryPath(f: MemoryFilter): string {
  const query = new URLSearchParams()
  if (f.portal !== undefined) query.set('portal', f.portal)
  if (f.source !== undefined) query.set('source', f.source)
  if (f.pinned !== undefined) query.set('pinned', String(f.pinned))
  if (f.stale !== undefined) query.set('stale', String(f.stale))
  const q = f.q?.trim() ?? ''
  if (q !== '') query.set('q', q.slice(0, 300))
  const s = query.toString()
  return s === '' ? MEMORY : `${MEMORY}?${s}`
}

/** Every memory read starts with this key, so one invalidation reads them all again. */
export const MEMORY_KEY = ['wb-memory'] as const

/** The facts the filter keeps, pinned first; the last answer stays up while a new one loads. */
export function useMemoryFacts(filter: MemoryFilter) {
  const client = useCore()
  const path = memoryPath(filter)
  return useQuery<MemoryFact[], CoreError>({
    queryKey: [...MEMORY_KEY, 'facts', path],
    queryFn: async ({ signal }) => (await client.request('GET', path, Facts, { signal })).facts,
    placeholderData: keepPreviousData,
  })
}

/**
 * The assistant setting `aboutMeConverted` (#152): true once "about me" became pinned facts, so
 * Silas sends those instead of the whole text. A core from before it sends none: false. Read
 * under the page's own key, since the hub's `AssistantView` drops keys it does not name.
 */
const AboutMeSetting = z.object({
  settings: z.looseObject({
    aboutMeConverted: z.boolean().optional(),
    aboutMe: z.boolean().optional(),
  }),
})

export function useAboutMeConverted() {
  const client = useCore()
  return useQuery<boolean, CoreError>({
    queryKey: [...MEMORY_KEY, 'aboutMeConverted'],
    queryFn: async ({ signal }) =>
      (await client.request('GET', '/v1/assistant', AboutMeSetting, { signal })).settings
        .aboutMeConverted === true,
  })
}

/**
 * The assistant setting `aboutMe`: send the "about me" text with every message. Its switch sits
 * on Memory beside the text (#1440), and saves at once.
 */
export function useAboutMeSend() {
  const client = useCore()
  const queryClient = useQueryClient()
  const read = useQuery<boolean, CoreError>({
    queryKey: [...MEMORY_KEY, 'aboutMe'],
    queryFn: async ({ signal }) =>
      (await client.request('GET', '/v1/assistant', AboutMeSetting, { signal })).settings
        .aboutMe === true,
  })
  const save = useMutation<unknown, CoreError, boolean>({
    mutationFn: (aboutMe) =>
      client.request('PATCH', '/v1/assistant', z.unknown(), { body: { aboutMe } }),
    onSuccess: async () => {
      // The Silas page reads the same settings under the hub's own key.
      await queryClient.invalidateQueries({ queryKey: coreKey('/v1/assistant') })
      await queryClient.invalidateQueries({ queryKey: [...MEMORY_KEY, 'aboutMe'] })
    },
  })
  return { read, save }
}

/** A new fact from the hub: core makes it the owner's, at full confidence. */
export interface NewFact {
  text: string
  portal: string
  sensitivity?: string
  pinned?: boolean
}

/** An edit: each field given changes; the fact counts as confirmed now. */
export interface FactEdit {
  text?: string
  portal?: string
  sensitivity?: string
}

/** Everything GET /v1/memory/export answers: every fact with all its stored fields. */
export const MemoryExport = z.looseObject({
  exportedAt: z.string(),
  count: z.number(),
  facts: z.array(z.unknown()),
})
export type MemoryExport = z.output<typeof MemoryExport>

const at = (id: string) => `${MEMORY}/${encodeURIComponent(id)}`

/** The page's writes. Each answers what core answers; `refresh` reads the facts again. */
export function useMemoryCalls() {
  const client = useCore()
  const queryClient = useQueryClient()
  return {
    add: async (body: NewFact) => (await client.request('POST', MEMORY, OneFact, { body })).fact,
    edit: async (id: string, body: FactEdit) =>
      (await client.request('PATCH', at(id), OneFact, { body })).fact,
    pin: async (id: string, pinned: boolean) =>
      (await client.request('POST', `${at(id)}/${pinned ? 'pin' : 'unpin'}`, OneFact)).fact,
    confirm: async (id: string) =>
      (await client.request('POST', `${at(id)}/confirm`, OneFact)).fact,
    forget: async (id: string) => (await client.request('DELETE', at(id), Forgot)).forgot,
    forgetAll: async () =>
      (await client.request('POST', `${MEMORY}/forget-all`, Forgot, { body: {} })).forgot,
    exportAll: () => client.request('GET', `${MEMORY}/export`, MemoryExport),
    /** Silas sends the pinned facts from now on, not the whole "about me" text. */
    markAboutMeConverted: async () => {
      await client.request('PATCH', '/v1/assistant', z.unknown(), {
        body: { aboutMeConverted: true },
      })
      // The Silas page reads the same settings under the hub's own key.
      await queryClient.invalidateQueries({ queryKey: coreKey('/v1/assistant') })
    },
    refresh: () => queryClient.invalidateQueries({ queryKey: MEMORY_KEY }),
  }
}

/** Hands the owner a file to keep: the browser's download, where they choose to save it. */
export type SaveFile = (name: string, text: string) => void

export const downloadFile: SaveFile = (name, text) => {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.append(a)
  a.click()
  a.remove()
  // Revoked after the click has handed the file over.
  setTimeout(() => {
    URL.revokeObjectURL(url)
  }, 10_000)
}
