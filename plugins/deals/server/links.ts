// Links in offers (search lane): only https product pages, tracking and affiliate parts removed.
// A link the owner taps goes straight to the store: no shortener, no redirector, no tracker.

/** Link shorteners and redirect or affiliate hops: they hide where a link goes. */
const REDIRECT_HOSTS: ReadonlySet<string> = new Set([
  'bit.ly',
  't.co',
  'goo.gl',
  'amzn.to',
  'amzn.eu',
  'a.co',
  'lnkd.in',
  'tinyurl.com',
  'ow.ly',
  'buff.ly',
  'is.gd',
  'rebrand.ly',
  'cutt.ly',
  'shorturl.at',
  'rb.gy',
  't.ly',
  'tiny.cc',
  's.id',
  'bl.ink',
  'l.facebook.com',
  'lm.facebook.com',
  'out.reddit.com',
  'href.li',
  'go.redirectingat.com',
  'click.linksynergy.com',
  'prf.hn',
  'awin1.com',
  'anrdoezrs.net',
  'jdoqocy.com',
  'tkqlhce.com',
  'dpbolvw.net',
  'kqzyfj.com',
])

/** Query parameters that only track the click, on any site. */
const TRACKERS: ReadonlySet<string> = new Set([
  'gclid',
  'gclsrc',
  'dclid',
  'gbraid',
  'wbraid',
  'fbclid',
  'msclkid',
  'yclid',
  'twclid',
  'ttclid',
  'igshid',
  'li_fat_id',
  'mc_cid',
  'mc_eid',
  '_ga',
  '_gl',
  'epik',
  's_kwcid',
  'ef_id',
  'irclickid',
  'irgwc',
  'clickid',
  'cjevent',
  'cjdata',
  'ranmid',
  'raneaid',
  'ransiteid',
  'spm',
  'scid',
])

/** Amazon's affiliate tag, its ref trail and its search-result breadcrumbs. */
const AMAZON_TRACKERS: ReadonlySet<string> = new Set([
  'tag',
  'ref',
  'ref_',
  'linkcode',
  'linkid',
  'ascsubtag',
  'creative',
  'creativeasin',
  'camp',
  'qid',
  'sr',
  'sprefix',
  'crid',
  'content-id',
  'dib',
  'dib_tag',
  'social_share',
  '_encoding',
])

const parse = (url: string): URL | null => {
  try {
    return new URL(url.trim())
  } catch {
    return null
  }
}

/** A host the open internet can reach by name: a letters top-level domain, no IP, no local. */
const isPublicName = (host: string): boolean => {
  const labels = host.split('.')
  const tld = labels.at(-1) ?? ''
  if (labels.length < 2 || !/^(?:[a-z]{2,}|xn--[a-z0-9-]+)$/.test(tld)) return false
  return !['localhost', 'local', 'internal', 'lan', 'arpa', 'test', 'invalid'].includes(tld)
}

const isAmazon = (host: string): boolean => /(?:^|\.)amazon\.[a-z.]+$/.test(host)

/** One site within the other, as a store and its own CDN or shop subdomain are. */
const sameSite = (a: string, b: string): boolean =>
  a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`)

/** How many times a text is decoded again, at most, to find a link hidden under its encodings. */
const MAX_DECODES = 4

/** A text as the URL parser reads it: no tabs or line breaks, backslashes as slashes. */
const asParsed = (s: string): string =>
  s
    .replace(/[\t\n\r]/g, '')
    .replace(/\\/g, '/')
    .trim()

/**
 * What a text may hide: itself and each decoding of it until it stops changing (at most
 * MAX_DECODES), and every base64 "http…" ("aHR0c…", which some ad and forum hops carry) in them.
 */
const readings = (text: string): string[] => {
  const out = [asParsed(text)]
  for (let i = 0; i < MAX_DECODES; i++) {
    const last = out.at(-1) ?? ''
    let next: string
    try {
      next = asParsed(decodeURIComponent(last))
    } catch {
      break
    }
    if (next === last) break
    out.push(next)
  }
  for (const v of [...out]) {
    for (const m of v.matchAll(/aHR0c/g)) {
      out.push(asParsed(Buffer.from(v.slice(m.index), 'base64').toString('utf8')))
    }
  }
  return out
}

/** Whether a text read as a link (as the URL parser would) goes to another site than `host`. */
const leavesSite = (v: string, host: string): boolean => {
  const target = parse(v.startsWith('//') ? `https:${v}` : v)
  if (target === null) return /^(?:https?:|\/\/)/i.test(v)
  if (target.protocol !== 'http:' && target.protocol !== 'https:') return false
  const to = hostOf(target.href)
  return to === null || !isPublicName(to) || !sameSite(to, host)
}

/**
 * Whether a text (a parameter's name or value, or a path) carries a link to another site, from
 * any "http(s):" in any of its readings and, with `fromStart`, from its start: a hop names its
 * target `url`, `u2`, `adurl`, `dl` or anything else, and spells it however the parser takes it.
 */
const pointsElsewhere = (text: string, host: string, fromStart = true): boolean =>
  readings(text).some((v) => {
    const at = [...v.matchAll(/https?:/gi)].map((m) => m.index)
    return (fromStart ? [0, ...at] : at).some((i) => leavesSite(v.slice(i), host))
  })

/** Whether a store as written is a site name, such as "walmart.com". */
export const isHost = (s: string): boolean => /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(s)

/** "Walmart", "walmart.com" and "www.walmart.com" all to "walmart", for matching stores. */
export const storeKey = (s: string): string => {
  const t = s
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
  return (isHost(t) ? (t.split('.')[0] ?? '') : t).replace(/[^a-z0-9]/g, '')
}

/** "walmart.com" for a link, or null. */
export const hostOf = (url: string): string | null => {
  const host = parse(url)?.hostname.toLowerCase() ?? ''
  return host === '' ? null : host.replace(/^www\./, '')
}

/** The link cleaned for the owner, or null when it is not a safe product page. */
export const cleanUrl = (url: string): string | null => {
  if (url.length > 2_000) return null
  const u = parse(url)
  if (u?.protocol !== 'https:' || u.port !== '') return null
  if (u.username !== '' || u.password !== '') return null
  const host = hostOf(u.href)
  if (host === null || !isPublicName(host) || REDIRECT_HOSTS.has(host)) return null
  const keys = [...new Set(u.searchParams.keys())]
  const amazon = isAmazon(host)
  const dropped = keys.filter((k) => {
    const key = k.toLowerCase()
    if (key.startsWith('utm_') || TRACKERS.has(key)) return true
    return amazon && (AMAZON_TRACKERS.has(key) || /^p[df]_rd_/.test(key))
  })
  for (const k of dropped) u.searchParams.delete(k)
  // A hop to another site, by any parameter the link keeps (its name or its value) or in its path
  // ("/out/https%3A…"): the owner's tap would leave the store. A path is read only from a link
  // it carries, so a store's own "//" in a path stays.
  const params = [...u.searchParams.keys(), ...u.searchParams.values()]
  if (params.some((p) => pointsElsewhere(p, host))) return null
  if (pointsElsewhere(u.pathname, host, false)) return null
  // Amazon also puts its ref trail in the path: /dp/B000000000/ref=sr_1_1.
  if (amazon) u.pathname = u.pathname.replace(/\/ref=[^/]*$/, '')
  u.hash = ''
  return u.href
}
