// Local Ring server for the desktop widget. Bound to 127.0.0.1 only. Never logs tokens.
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { getApi } from './token-store.mjs'
import { setFfmpegPath } from 'ring-client-api/ffmpeg'
import * as P from '../../shared/paths.mjs'

const dir = path.dirname(fileURLToPath(import.meta.url))
const PORT = 8765
// Requests must name the server by its local address, so a web page that rebinds its DNS name to 127.0.0.1 can't read the camera.
const HOSTS = ['127.0.0.1:8765', 'localhost:8765']
const DATA_DIR = path.join(P.DATA, 'ring')
const logf = path.join(DATA_DIR, 'server.log')
const log = (...a) => fs.appendFileSync(logf, new Date().toISOString() + ' ' + a.join(' ').replace(/[A-Za-z0-9_\-\.]{60,}/g, '***') + '\n')
const cfg = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'config.json'), 'utf8'))
setFfmpegPath(cfg.ffmpeg)

// Re-reads the device list from Ring's cloud every 5 minutes so /api/cameras reports a current battery level. This doesn't wake the camera.
const api = await getApi({ debug: false, cameraStatusPollingSeconds: 300 })
let cams = []
async function cameras() { if (!cams.length) cams = await api.getCameras(); return cams }
const cam = async (id) => (await cameras()).find(c => String(c.id) === String(id))
const fmt = (iso) => new Date(iso).toLocaleString('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const snapCache = new Map() // id -> {t: when the photo was taken, tried: last fetch, b: jpeg}
// Every fresh snapshot wakes a battery camera, so it gets at most one per 10 minutes, counted from the last try, unless the caller forces one.
const snapMaxAge = (c) => c.operatingOnBattery ? 10 * 60000 : 25000
const lives = new Map() // id -> {session, clients:Set}

function json(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)) }

async function startLive(c) {
  let L = lives.get(c.id); if (L) return L
  L = { clients: new Set(), session: null }; lives.set(c.id, L)
  try {
    L.session = await c.streamVideo({
      video: ['-vcodec', 'mjpeg', '-q:v', '6', '-vf', 'scale=960:-2'],
      audio: ['-an'],
      output: ['-f', 'mpjpeg', 'pipe:1'],
      stdoutCallback: (buf) => { for (const r of L.clients) r.write(buf) }
    })
    L.session.onCallEnded.subscribe(() => { for (const r of L.clients) r.end(); lives.delete(c.id); log('live ended', c.name) })
    log('live started', c.name)
  } catch (e) { lives.delete(c.id); throw e }
  return L
}
function stopLive(id) { const L = lives.get(id); if (L) { try { L.session?.stop() } catch {}; lives.delete(id); log('live stopped') } }

const page = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>
body{margin:0;background:#16161a;color:#fff;font-family:'Segoe UI Variable Display','Segoe UI',sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh}
.v{max-width:96vw;max-height:86vh;border-radius:16px;box-shadow:0 10px 40px #0009;background:#000}
.t{opacity:.7;font-size:13px;margin-top:12px}.live{color:#ff4d4d;font-weight:600}</style></head><body>${body}</body></html>`

http.createServer(async (req, res) => {
  if (!HOSTS.includes(String(req.headers.host || '').toLowerCase())) return json(res, 403, { error: 'bad host' })
  const u = new URL(req.url, 'http://x'); const p = u.pathname.split('/').filter(Boolean)
  try {
    if (u.pathname === '/api/cameras') {
      return json(res, 200, (await cameras()).map(c => ({ id: c.id, name: c.name, model: c.model, battery: c.batteryLevel, hasLight: c.hasLight })))
    }
    if (p[0] === 'api' && p[1] === 'snapshot') {
      const c = await cam(p[2]); if (!c) return json(res, 404, { error: 'no camera' })
      let s = snapCache.get(c.id)
      if (!s || Date.now() - s.tried > snapMaxAge(c) || u.searchParams.has('force')) {
        const tried = Date.now(); snapCache.set(c.id, s = { ...s, tried }) // requests that come in meanwhile get the photo we already have
        try { const b = await c.getSnapshot(); snapCache.set(c.id, s = { t: b.timeMillis || tried, tried, b }) }
        catch (e) { log('snapshot err', e.message) }
      }
      if (!s.b) return json(res, 503, { error: 'snapshot unavailable' })
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store', 'X-Snapshot-Time': new Date(s.t).toISOString() }); return res.end(s.b)
    }
    if (p[0] === 'api' && p[1] === 'history') {
      const c = await cam(p[2]); if (!c) return json(res, 404, { error: 'no camera' })
      const h = await c.getEvents({ limit: Number(u.searchParams.get('limit') || 20) })
      return json(res, 200, (h.events || []).map(e => ({ id: e.ding_id_str, kind: e.kind, cv: e.cv_properties?.detection_type || null, time: e.created_at, local: fmt(e.created_at), recording: e.recording_status, favorite: e.favorite })))
    }
    if (p[0] === 'api' && p[1] === 'clip') {
      const c = await cam(p[2]); if (!c) return json(res, 404, { error: 'no camera' })
      try { const url = await c.getRecordingUrl(p[3], { transcoded: false }); if (!url) throw new Error('none')
        if (u.searchParams.has('json')) return json(res, 200, { ok: true })
        res.writeHead(302, { Location: url }); return res.end() }
      catch (e) { log('clip err', e.message); return json(res, 402, { error: 'Clip not available. Recorded clips need a Ring Protect subscription.' }) }
    }
    if (p[0] === 'clip') {
      return res.end(page('Ring clip', `<video class="v" src="/api/clip/${p[1]}/${p[2]}" controls autoplay onerror="document.querySelector('.t').textContent='Clip not available. Recorded clips need a Ring Protect subscription.'"></video><div class="t">Recorded event</div>`))
    }
    if (p[0] === 'live' && p[1] && !p[2]) {
      const c = await cam(p[1]); const n = c ? c.name : 'Camera'
      return res.end(page(`${n} · Live`, `<img class="v" src="/api/live/${p[1]}" onerror="document.querySelector('.t').textContent='Live view could not start. Close and try again.'"><div class="t"><span class="live">● LIVE</span> ${n} — closing this window ends the stream</div>`))
    }
    if (p[0] === 'api' && p[1] === 'live') {
      const c = await cam(p[2]); if (!c) return json(res, 404, { error: 'no camera' })
      const L = await startLive(c)
      res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace;boundary=ffmpeg', 'Cache-Control': 'no-store', Connection: 'close' })
      L.clients.add(res)
      req.on('close', () => { L.clients.delete(res); if (!L.clients.size) setTimeout(() => { if (!L.clients.size) stopLive(c.id) }, 1500) })
      return
    }
    if (p[0] === 'api' && p[1] === 'stop') { stopLive(Number(p[2])); return json(res, 200, { ok: true }) }
    if (u.pathname === '/api/health') return json(res, 200, { ok: true, lives: lives.size })
    json(res, 404, { error: 'not found' })
  } catch (e) { log('err', req.url.split('?')[0], e.message); if (!res.headersSent) json(res, 500, { error: e.message }) }
}).listen(PORT, '127.0.0.1', () => log('listening', PORT))
process.on('unhandledRejection', (e) => log('unhandled', e?.message || e))

