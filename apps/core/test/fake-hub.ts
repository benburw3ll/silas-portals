// A stand-in for v0.1's hub on a free port: the same routes core calls, the same Bearer check,
// and 200 for every answer it has, as the real hub does. Synthetic data only.
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

/** v0.1-shaped action definitions (OpenAI function style), synthetic. */
export const DEFS = [
  {
    name: 'hue_set',
    description: 'Turn a light on or off.',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Room or light.' },
        power: { type: 'string', enum: ['on', 'off'] },
      },
      required: ['target'],
    },
  },
  {
    name: 'get_status',
    description: 'Widget status.',
    parameters: { type: 'object', properties: {} },
  },
  { name: 'meal_check', description: 'Tick off a meal item.' },
  { name: 'bot_rules', description: 'Admin only in v0.1.', parameters: { type: 'object' } },
  { name: 'Bad-Name', description: 'Not a valid core name.' },
  {
    name: 'odd',
    description: 'Parameters that are not an object.',
    parameters: { type: 'string' },
  },
]

/** v0.1's Bot tab view (GET /api/bot) for DEFS: its areas, settings and prompt, synthetic. */
export const BOT_VIEW = {
  settings: { owner: 'Sam', rules: [], tools: {} },
  groups: [
    {
      key: 'hue',
      name: 'Hue',
      about: 'smart lights',
      tools: [{ name: 'hue_set', label: 'Turn lights on/off', description: '', on: true }],
    },
    {
      key: 'meal',
      name: 'Meal plan',
      about: 'the day’s meal checklist',
      tools: [{ name: 'meal_check', label: 'Tick off meals', description: '', on: true }],
    },
    {
      key: 'programs',
      name: 'Widget programs',
      about: 'the widgets themselves',
      tools: [{ name: 'get_status', label: 'See which widgets run', description: '', on: true }],
    },
    {
      key: 'bot',
      name: 'Bot rules',
      about: 'the standing rules you follow, which the owner can teach you',
      tools: [{ name: 'bot_rules', label: 'Learn rules', description: '', on: true }],
    },
  ],
}

export interface FakeHub {
  url: string
  token: string
  calls: { path: string; auth: string | undefined; body: unknown }[]
  /** What POST /api/actions/<name> answers; undefined never answers. */
  answers: Record<string, unknown>
  defs: unknown[]
  /** What GET /api/bot answers; undefined gives a 404. */
  bot: unknown
  close: () => Promise<void>
}

const readBody = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let text = ''
    req.on('data', (d: Buffer) => (text += d.toString()))
    req.on('end', () => {
      resolve(text)
    })
  })

/** A stand-in for v0.1's hub: the same routes, the same Bearer check, 200 for every answer. */
export async function fakeHub(token: string): Promise<FakeHub> {
  const hub: FakeHub = {
    token,
    calls: [],
    answers: {},
    defs: DEFS,
    bot: BOT_VIEW,
    url: '',
    close: () => Promise.resolve(),
  }
  const server: Server = createServer((req, res) => {
    void (async () => {
      const auth = req.headers.authorization
      const body = await readBody(req)
      if (auth !== `Bearer ${hub.token}`) {
        res.writeHead(401).end('{"error":"bad token"}')
        return
      }
      const send = (o: unknown) =>
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(o))
      if (req.method === 'GET' && req.url === '/api/actions') {
        send(hub.defs)
        return
      }
      if (req.method === 'GET' && req.url === '/api/bot' && hub.bot !== undefined) {
        send(hub.bot)
        return
      }
      const name = /^\/api\/actions\/(\w+)$/.exec(req.url ?? '')?.[1]
      if (req.method === 'POST' && name !== undefined) {
        hub.calls.push({ path: req.url ?? '', auth, body: JSON.parse(body) as unknown })
        if (name in hub.answers) send(hub.answers[name])
        return
      }
      res.writeHead(404).end()
    })()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  hub.url = `http://127.0.0.1:${String(port)}`
  hub.close = () =>
    new Promise((resolve) => {
      server.closeAllConnections()
      server.close(() => {
        resolve()
      })
    })
  return hub
}
