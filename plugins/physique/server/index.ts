// Physique on the server (a port of v0.1's Physique widget, ADR-0012).
// - Shadow mode: v0.1 still owns Documents\Physique. physique.import mirrors it every 5 minutes
//   (and before each read): checkins.json and inspiration.json into tables, in v0.1's own JSON
//   shape; every image into the plugin's blobs (ADR-0016), by v0.1's file name; settings.json,
//   prompt.txt and v0.1's default-focus and default-prompt overrides. Then it checks parity:
//   the export rendered from the tables against v0.1's files.
// - Write mode (after the cutover): check-ins, inspiration and judgements are saved in the
//   database and blobs only (ADR-0013). Only if the owner set export folders is Physique also
//   written there in v0.1's layout; `cli plugins export physique <folder>` does it once, for a
//   rollback.
// "Judge me" sends photos to Claude only after the owner's consent, recorded with its version.
// Logs carry counts, states and costs, never notes, prompts, scores or photos.
import {
  ActionError,
  blobExtension,
  defineJob,
  definePlugin,
  IMAGE_BLOB_TYPES,
  implement,
  isImageBlobType,
  type PluginContext,
} from '@widgetbutler/sdk'
import { asc, eq, notInArray } from 'drizzle-orm'
import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { z } from 'zod'
import {
  addCheckin,
  addInspiration,
  archiveInspiration,
  CATEGORIES,
  checkins as checkinsAction,
  consent,
  CONSENT_VERSION,
  dashboard,
  judge,
  MAX_JUDGE_PHOTOS,
  MAX_JUDGE_REFERENCES,
  photo,
  setCompare,
  setPrompt,
  updated,
  type Checkin,
  type Parity,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { judgePhotos, type JudgeImage, type JudgeReference } from './judge.ts'
import {
  ARCHIVE,
  CHECKINS_FILE,
  cleanName,
  DEFAULT_FOCUS,
  DEFAULT_PROMPT,
  IMAGE_FILE,
  INSPIRATION,
  INSPIRATION_FILE,
  localIso,
  parseCompare,
  parseFocus,
  parseList,
  parsePrompt,
  PHOTOS,
  photosOf,
  PROMPT_FILE,
  renderList,
  sameJson,
  SETTINGS_FILE,
  stamp,
  type Entry,
} from './legacy.ts'
import { checkins, files, inspiration, settings } from './schema.ts'

const SETTINGS_ROW = 1
const LB_PER_KG = 2.20462262
const MIN_LBS = 50
const MAX_LBS = 700
const IMAGE_FOLDERS = [PHOTOS, INSPIRATION, ARCHIVE] as const

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const round1 = (v: number) => Math.round(v * 10) / 10

async function readMaybe(path: string): Promise<Uint8Array | null> {
  try {
    return new Uint8Array(await readFile(path))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

/** The image files directly in one of v0.1's folders, by name. */
async function imagesIn(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir, { withFileTypes: true }))
      .filter((e) => e.isFile() && IMAGE_FILE.test(e.name))
      .map((e) => e.name)
      .sort()
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
}

const decode = (b64: string) => new Uint8Array(Buffer.from(b64, 'base64'))
/** Physique keeps photos only: blobs would also take an MP4. */
const IMAGES_ONLY = { types: IMAGE_BLOB_TYPES }

export function physiquePlugin() {
  // Per core process: how the last shadow import compared.
  let parity: z.input<typeof Parity> | null = null

  const list = (ctx: PluginContext, table: typeof checkins | typeof inspiration): Entry[] =>
    ctx.db
      .select()
      .from(table)
      .orderBy(asc(table.ord))
      .all()
      .map((r) => JSON.parse(r.data) as Entry)

  const settingsRow = (ctx: PluginContext) =>
    ctx.db.select().from(settings).where(eq(settings.id, SETTINGS_ROW)).get()

  function saveSettings(ctx: PluginContext, set: Partial<typeof settings.$inferInsert>): void {
    ctx.db
      .insert(settings)
      .values({ id: SETTINGS_ROW, ...set })
      .onConflictDoUpdate({ target: settings.id, set })
      .run()
  }

  const fileRow = (ctx: PluginContext, path: string) =>
    ctx.db.select().from(files).where(eq(files.path, path)).get()

  function replaceList(
    ctx: PluginContext,
    table: typeof checkins | typeof inspiration,
    entries: readonly Entry[],
  ): void {
    ctx.db.transaction((tx) => {
      tx.delete(table).run()
      entries.forEach((e, ord) => {
        tx.insert(table)
          .values({ ord, data: JSON.stringify(e) })
          .run()
      })
    })
  }

  const changed = (ctx: PluginContext) => {
    ctx.emit(updated, { at: ctx.now().toISOString() })
  }

  /** Shadow mode: mirror v0.1's Physique folder, when anything in it changed. */
  async function importShadow(ctx: PluginContext): Promise<void> {
    if (ctx.legacyDocuments === null) return
    const dir = join(ctx.legacyDocuments, 'Physique')
    const read = (name: string) => readMaybe(join(dir, name))
    const v01 = {
      checkins: await read(CHECKINS_FILE),
      inspiration: await read(INSPIRATION_FILE),
      settings: await read(SETTINGS_FILE),
      prompt: await read(PROMPT_FILE),
      defaultFocus:
        ctx.legacyRoot === null
          ? null
          : await readMaybe(join(ctx.legacyRoot, 'data', 'physique', 'default-focus.txt')),
      defaultPrompt:
        ctx.legacyRoot === null
          ? null
          : await readMaybe(join(ctx.legacyRoot, 'data', 'physique', 'default-prompt.txt')),
    }
    const images: { path: string; size: number; mtime: number }[] = []
    for (const folder of IMAGE_FOLDERS) {
      for (const name of await imagesIn(join(dir, ...folder.split('/')))) {
        const s = await stat(join(dir, ...folder.split('/'), name))
        images.push({ path: `${folder}/${name}`, size: s.size, mtime: s.mtimeMs })
      }
    }
    const hash = createHash('sha256')
    for (const [k, v] of Object.entries(v01)) hash.update(`${k}:${v === null ? '-' : sha256(v)};`)
    for (const i of images) hash.update(`${i.path}:${String(i.size)}:${String(i.mtime)};`)
    const digest = hash.digest('hex')
    if (settingsRow(ctx)?.legacyHash === digest) return

    let checkinList: Entry[]
    let inspirationList: Entry[]
    try {
      checkinList = v01.checkins === null ? [] : parseList(v01.checkins, 'date')
      inspirationList = v01.inspiration === null ? [] : parseList(v01.inspiration, 'file')
    } catch {
      ctx.log.warn({}, "v0.1's Physique JSON isn't readable (mid-write?); kept the last import")
      return
    }

    let skipped = 0
    const kept: string[] = []
    for (const img of images) {
      const bytes = await readFile(join(dir, ...img.path.split('/')))
      let id: string
      try {
        id = (await ctx.blobs.put(new Uint8Array(bytes), IMAGES_ONLY)).id
      } catch (err) {
        if (err instanceof ActionError && err.code === 'invalid_blob') {
          skipped++
          continue
        }
        throw err
      }
      kept.push(img.path)
      const old = fileRow(ctx, img.path)
      if (old?.original === id) continue
      ctx.db
        .insert(files)
        .values({ path: img.path, original: id, view: null, thumb: null })
        .onConflictDoUpdate({ target: files.path, set: { original: id, view: null, thumb: null } })
        .run()
    }
    ctx.db.delete(files).where(notInArray(files.path, kept)).run()
    replaceList(ctx, checkins, checkinList)
    replaceList(ctx, inspiration, inspirationList)
    saveSettings(ctx, {
      compare: parseCompare(v01.settings),
      prompt:
        v01.prompt === null ? null : new TextDecoder().decode(v01.prompt).replace(/^\uFEFF/, ''),
      defaultPrompt: parsePrompt(v01.defaultPrompt),
      defaultFocus: JSON.stringify(parseFocus(v01.defaultFocus)),
      legacyHash: digest,
    })

    // Parity: what an export would write, against v0.1's files.
    const differs: string[] = []
    const json = (bytes: Uint8Array | null, ours: unknown, name: string) => {
      if (bytes === null) return
      try {
        if (!sameJson(JSON.parse(new TextDecoder().decode(bytes).replace(/^\uFEFF/, '')), ours)) {
          differs.push(name)
        }
      } catch {
        differs.push(name)
      }
    }
    json(v01.checkins, JSON.parse(renderList(list(ctx, checkins))), CHECKINS_FILE)
    json(v01.inspiration, JSON.parse(renderList(list(ctx, inspiration))), INSPIRATION_FILE)
    const ourCompare = settingsRow(ctx)?.compare ?? null
    if ((v01.settings === null) !== (ourCompare === null)) differs.push(SETTINGS_FILE)
    for (const img of images) {
      const row = fileRow(ctx, img.path)
      const bytes = await readFile(join(dir, ...img.path.split('/')))
      if (row?.original !== sha256(new Uint8Array(bytes))) differs.push(img.path)
    }
    parity = {
      state: v01.checkins === null ? 'missing' : differs.length === 0 ? 'match' : 'differs',
      differs: differs.slice(0, 20),
      checkedAt: ctx.now().toISOString(),
    }
    ctx.log.info(
      {
        checkins: checkinList.length,
        inspiration: inspirationList.length,
        images: kept.length,
        skipped,
        parity: parity.state,
        differing: differs.length,
      },
      'imported v0.1 Physique',
    )
    changed(ctx)
  }

  /** Write mode: Physique in v0.1's layout in every export folder, if the owner set any. */
  async function exportAll(ctx: PluginContext): Promise<void> {
    const first = await ctx.exports.write(CHECKINS_FILE, renderList(list(ctx, checkins)))
    if (first.length === 0) return // No export folders: the database is the only copy.
    const results = [...first]
    results.push(...(await ctx.exports.write(INSPIRATION_FILE, renderList(list(ctx, inspiration)))))
    const s = settingsRow(ctx)
    if (s?.compare !== null && s?.compare !== undefined) {
      const body = `${JSON.stringify({ compare_inspiration: s.compare }, null, 2)}\n`
      results.push(...(await ctx.exports.write(SETTINGS_FILE, body)))
    }
    if (s?.prompt !== null && s?.prompt !== undefined) {
      results.push(...(await ctx.exports.write(PROMPT_FILE, s.prompt)))
    }
    for (const row of ctx.db.select().from(files).all()) {
      const blob = await ctx.blobs.get(row.original)
      if (blob !== null) results.push(...(await ctx.exports.write(row.path, blob.data)))
    }
    const failed = results.filter((r) => r.status === 'failed').length
    const written = results.filter((r) => r.status === 'written').length
    const log = failed > 0 ? ctx.log.warn.bind(ctx.log) : ctx.log.info.bind(ctx.log)
    log({ written, failed, files: results.length }, 'exported Physique')
  }

  const fresh = async (ctx: PluginContext) => {
    if (ctx.mode() === 'shadow') await importShadow(ctx)
  }

  /** Stores an upload's original and its smaller copies under a free v0.1-style path. */
  async function storeUpload(
    ctx: PluginContext,
    folder: string,
    base: string,
    upload: { original: string; view?: string | undefined; thumb?: string | undefined },
  ): Promise<string> {
    const put = async (b64: string) => await ctx.blobs.put(decode(b64), IMAGES_ONLY)
    const original = await put(upload.original)
    const view = upload.view === undefined ? null : (await put(upload.view)).id
    const thumb = upload.thumb === undefined ? null : (await put(upload.thumb)).id
    let name = `${base}.${blobExtension(original.type)}`
    for (let n = 2; fileRow(ctx, `${folder}/${name}`) !== undefined; n++) {
      name = `${base}-${String(n)}.${blobExtension(original.type)}`
    }
    ctx.db
      .insert(files)
      .values({ path: `${folder}/${name}`, original: original.id, view, thumb })
      .run()
    return name
  }

  const photoOf = (ctx: PluginContext, path: string) => {
    const row = fileRow(ctx, path)
    return row === undefined
      ? null
      : {
          name: path.split('/').pop() ?? path,
          original: row.original,
          view: row.view,
          thumb: row.thumb,
        }
  }

  const strings = (v: unknown): string[] =>
    Array.isArray(v)
      ? v.filter((x): x is string => typeof x === 'string')
      : typeof v === 'string'
        ? [v]
        : []

  function toCheckin(ctx: PluginContext, e: Entry, index: number): z.input<typeof Checkin> {
    const unit = ctx.owner().units.weight
    const lbs = typeof e.weight === 'number' ? e.weight : null
    const raw = e.scores !== null && typeof e.scores === 'object' ? (e.scores as Entry) : null
    const scores =
      raw === null
        ? null
        : Object.fromEntries(
            CATEGORIES.flatMap((c) => (typeof raw[c] === 'number' ? [[c, raw[c]]] : [])),
          )
    const ai = e.ai !== null && typeof e.ai === 'object' ? (e.ai as Entry) : null
    return {
      index,
      date: String(e.date),
      weight: lbs === null ? null : unit === 'lb' ? lbs : round1(lbs / LB_PER_KG),
      note: typeof e.note === 'string' ? e.note : '',
      status: typeof e.status === 'string' ? e.status : 'pending review',
      scores: scores === null || Object.keys(scores).length === 0 ? null : scores,
      focus: e.focus === undefined || e.focus === null ? null : strings(e.focus),
      photos: photosOf(e).flatMap((n) => {
        const p = photoOf(ctx, `${PHOTOS}/${n}`)
        return p === null ? [] : [p]
      }),
      advice:
        ai === null
          ? null
          : {
              physique_notes: strings(ai.physique_notes),
              priorities: strings(ai.priorities),
              vs_inspiration: strings(ai.vs_inspiration),
              grooming: strings(ai.grooming),
              fashion: strings(ai.fashion),
              refs_used: typeof ai.refs_used === 'number' ? ai.refs_used : 0,
              ref_note: typeof ai.ref_note === 'string' ? ai.ref_note : null,
            },
      judgedAt: typeof e.judged_at === 'string' ? e.judged_at : null,
      model: typeof e.model === 'string' ? e.model : null,
    }
  }

  const defaultPromptOf = (ctx: PluginContext) => settingsRow(ctx)?.defaultPrompt ?? DEFAULT_PROMPT

  const consented = (ctx: PluginContext) => settingsRow(ctx)?.consentVersion === CONSENT_VERSION

  return definePlugin({
    manifest,
    actions: [
      implement(checkinsAction, async ({ limit }, ctx) => {
        await fresh(ctx)
        const all = list(ctx, checkins)
        const n = Math.max(1, Math.min(20, Number(limit) || 5))
        const sorted = [...all].sort((a, b) => String(a.date).localeCompare(String(b.date)))
        return {
          ok: true as const,
          total: all.length,
          checkins: sorted
            .slice(-n)
            .map((e) => ({ ...e, date: String(e.date), photos: photosOf(e).length })),
        }
      }),

      implement(dashboard, async (_input, ctx) => {
        await fresh(ctx)
        const s = settingsRow(ctx)
        const defaultPrompt = s?.defaultPrompt ?? DEFAULT_PROMPT
        const focus =
          s?.defaultFocus === null || s?.defaultFocus === undefined
            ? null
            : (JSON.parse(s.defaultFocus) as string[] | null)
        return {
          mode: ctx.mode(),
          parity: ctx.mode() === 'shadow' ? parity : null,
          unit: ctx.owner().units.weight,
          checkins: list(ctx, checkins).map((e, i) => toCheckin(ctx, e, i)),
          defaultFocus: focus ?? DEFAULT_FOCUS,
          inspiration: list(ctx, inspiration).flatMap((e) => {
            const p = photoOf(ctx, `${INSPIRATION}/${String(e.file)}`)
            return p === null
              ? []
              : [
                  {
                    id: String(e.id ?? e.file),
                    label: typeof e.label === 'string' ? e.label : '',
                    note: typeof e.note === 'string' ? e.note : '',
                    addedAt: typeof e.added_at === 'string' ? e.added_at : null,
                    photo: p,
                  },
                ]
          }),
          compare: s?.compare ?? true,
          prompt: s?.prompt ?? defaultPrompt,
          defaultPrompt,
          consent: {
            given: s?.consentVersion === CONSENT_VERSION,
            version: CONSENT_VERSION,
            at: s?.consentVersion === CONSENT_VERSION ? (s.consentAt ?? null) : null,
          },
        }
      }),

      implement(photo, async ({ id }, ctx) => {
        const blob = await ctx.blobs.get(id)
        if (blob === null) throw new ActionError('not_found', 'That photo isn’t there.', 404)
        return { type: blob.type, data: Buffer.from(blob.data).toString('base64') }
      }),

      implement(addCheckin, async ({ weight, note, photos }, ctx) => {
        const unit = ctx.owner().units.weight
        let lbs: number | null = null
        if (weight !== undefined) {
          const asLbs = unit === 'lb' ? weight : weight * LB_PER_KG
          if (!(asLbs > MIN_LBS && asLbs < MAX_LBS)) {
            throw new ActionError(
              'out_of_range',
              unit === 'lb'
                ? 'Enter a weight in lb (e.g. 192.4)'
                : 'Enter a weight in kg (e.g. 87.3)',
            )
          }
          lbs = round1(asLbs)
        }
        if (lbs === null && photos.length === 0) {
          throw new ActionError('empty', 'Add photos or a weight')
        }
        const now = ctx.now()
        const tz = ctx.owner().timeZone
        const tag = stamp(now, tz)
        const names: string[] = []
        for (const [i, p] of photos.entries()) {
          names.push(await storeUpload(ctx, PHOTOS, `${tag}-${String(i + 1)}`, p))
        }
        const all = list(ctx, checkins)
        const entry: Entry = {
          date: ctx.dayOf(now),
          saved_at: localIso(now, tz),
          weight: lbs,
          note: note.trim(),
          photos: names,
          status: 'pending review',
          scores: null,
        }
        ctx.db
          .insert(checkins)
          .values({ ord: all.length, data: JSON.stringify(entry) })
          .run()
        ctx.log.info({ photos: names.length, weight: lbs !== null }, 'check-in saved')
        await exportAll(ctx)
        changed(ctx)
        return { index: all.length, photos: names.length }
      }),

      implement(addInspiration, async ({ label, note, images }, ctx) => {
        const now = ctx.now()
        const tz = ctx.owner().timeZone
        const tag = stamp(now, tz)
        const all = list(ctx, inspiration)
        const added: Entry[] = []
        for (const [i, img] of images.entries()) {
          const id = `${tag}-${String(i + 1)}`
          const file = await storeUpload(ctx, INSPIRATION, id, img)
          added.push({
            id,
            file,
            label: label.trim(),
            note: note.trim(),
            original: cleanName(img.fileName),
            added_at: localIso(now, tz),
          })
        }
        replaceList(ctx, inspiration, [...all, ...added])
        ctx.log.info({ added: added.length }, 'inspiration added')
        await exportAll(ctx)
        changed(ctx)
        return { added: added.length }
      }),

      implement(archiveInspiration, async ({ id }, ctx) => {
        const all = list(ctx, inspiration)
        const entry = all.find((e) => String(e.id ?? e.file) === id)
        if (entry === undefined) return { archived: false }
        const from = `${INSPIRATION}/${String(entry.file)}`
        const row = fileRow(ctx, from)
        if (row !== undefined) {
          ctx.db.transaction((tx) => {
            tx.delete(files).where(eq(files.path, from)).run()
            tx.insert(files)
              .values({ ...row, path: `${ARCHIVE}/${String(entry.file)}` })
              .onConflictDoUpdate({
                target: files.path,
                set: { original: row.original, view: row.view, thumb: row.thumb },
              })
              .run()
          })
        }
        replaceList(
          ctx,
          inspiration,
          all.filter((e) => e !== entry),
        )
        ctx.log.info({}, 'inspiration archived')
        await exportAll(ctx)
        changed(ctx)
        return { archived: true }
      }),

      implement(setCompare, async ({ on }, ctx) => {
        saveSettings(ctx, { compare: on })
        await exportAll(ctx)
        changed(ctx)
        return { compare: on }
      }),

      implement(setPrompt, async ({ prompt }, ctx) => {
        saveSettings(ctx, { prompt })
        await exportAll(ctx)
        changed(ctx)
        return { saved: true }
      }),

      implement(consent, (input, ctx) => {
        saveSettings(
          ctx,
          input.given
            ? { consentVersion: CONSENT_VERSION, consentAt: ctx.now().toISOString() }
            : { consentVersion: null, consentAt: null },
        )
        ctx.log.info({ given: input.given, version: CONSENT_VERSION }, 'photo consent')
        changed(ctx)
        return { given: input.given, version: CONSENT_VERSION }
      }),

      implement(judge, async ({ index }, ctx) => {
        if (!consented(ctx)) {
          throw new ActionError(
            'consent_required',
            'Agree to send photos to Claude first: the widget asks before the first "Judge me".',
            409,
          )
        }
        const all = list(ctx, checkins)
        const entry = all[index]
        if (entry === undefined)
          throw new ActionError('not_found', 'That check-in isn’t there.', 404)
        const load = async (path: string): Promise<JudgeImage | null> => {
          const row = fileRow(ctx, path)
          if (row === undefined) return null
          const blob = await ctx.blobs.get(row.view ?? row.original)
          return blob === null || !isImageBlobType(blob.type)
            ? null
            : { type: blob.type, data: blob.data }
        }
        const photos: JudgeImage[] = []
        for (const name of photosOf(entry)) {
          if (photos.length >= MAX_JUDGE_PHOTOS) break
          const img = await load(`${PHOTOS}/${name}`)
          if (img !== null) photos.push(img)
        }
        if (photos.length === 0) {
          throw new ActionError(
            'no_photos',
            'This check-in has no photos to judge. Add a check-in with photos first.',
            409,
          )
        }
        const s = settingsRow(ctx)
        const refs: JudgeReference[] = []
        if (s?.compare ?? true) {
          const addedAt = (e: Entry) => (typeof e.added_at === 'string' ? e.added_at : '')
          const newest = [...list(ctx, inspiration)].sort((a, b) =>
            addedAt(b).localeCompare(addedAt(a)),
          )
          for (const e of newest) {
            if (refs.length >= MAX_JUDGE_REFERENCES) break
            const img = await load(`${INSPIRATION}/${String(e.file)}`)
            if (img !== null) {
              refs.push({
                ...img,
                label: typeof e.label === 'string' ? e.label : '',
                note: typeof e.note === 'string' ? e.note : '',
              })
            }
          }
        }
        const result = await judgePhotos(ctx, {
          prompt: s?.prompt ?? defaultPromptOf(ctx),
          photos,
          refs,
        })
        const judged: Entry = {
          ...entry,
          scores: result.scores,
          status: 'reviewed',
          focus: result.advice.priorities.slice(0, 3),
          ai: result.advice,
          judged_at: localIso(ctx.now(), ctx.owner().timeZone),
          model: result.model,
        }
        ctx.db
          .update(checkins)
          .set({ data: JSON.stringify(judged) })
          .where(eq(checkins.ord, index))
          .run()
        ctx.log.info(
          { photos: photos.length, refs: result.advice.refs_used, usd: result.usd },
          'check-in judged',
        )
        await exportAll(ctx)
        changed(ctx)
        return {
          model: result.model,
          refsUsed: result.advice.refs_used,
          refNote: result.advice.ref_note,
          usd: result.usd,
        }
      }),
    ],
    events: [updated],
    jobs: [
      defineJob({
        name: 'physique.import',
        description: "Re-imports v0.1's Physique folder and checks parity (shadow mode only).",
        schedule: '*/5 * * * *',
        catchUp: false,
        mode: 'shadow',
        run: importShadow,
      }),
      defineJob({
        name: 'physique.export',
        description:
          "Writes Physique in v0.1's layout to the owner's export folders, if any (after cutover).",
        schedule: '50 3 * * *',
        mode: 'write',
        run: exportAll,
      }),
    ],
    migrations: new URL('../migrations/', import.meta.url),
  })
}

export default physiquePlugin()
