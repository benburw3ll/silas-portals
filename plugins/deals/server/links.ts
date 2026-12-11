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

/**
 * What a parameter's value may hide: itself, decoded once more, and a base64 "http…" ("aHR0c…",
 * which some ad and forum hops carry).
 */
const readings = (value: string): string[] => {
  const out = [value.trim()]
  try {
    out.push(decodeURIComponent(value).trim())
  } catch {
    // Not encoded once more.
  }
  for (const v of [...out]) {
    const at = v.indexOf('aHR0c')
    if (at >= 0) out.push(Buffer.from(v.slice(at), 'base64').toString('utf8').trim())
  }
  return out
}

/**
 * Whether a parameter's value is a link to another site, whatever the parameter is called: a hop
 * names its target `url`, `u2`, `adurl`, `dl` or anything else.
 */
const pointsElsewhere = (value: string, host: string): boolean =>
  readings(value).some((v) => {
    if (!/^(?:https?:)?\/\//i.test(v)) return false
    const target = hostOf(v.startsWith('//') ? `https:${v}` : v)
    return target === null || !isPublicName(target) || !sameSite(target, host)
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
  // A hop to another site, by any parameter the link keeps or in its path ("/out/https%3A…"): the
  // owner's tap would leave the store.
  if ([...u.searchParams.values()].some((v) => pointsElsewhere(v, host))) return null
  const carried = u.pathname.search(/https?(?::|%3a)|aHR0c/i)
  if (carried >= 0 && pointsElsewhere(u.pathname.slice(carried), host)) return null
  // Amazon also puts its ref trail in the path: /dp/B000000000/ref=sr_1_1.
  if (amazon) u.pathname = u.pathname.replace(/\/ref=[^/]*$/, '')
  u.hash = ''
  return u.href
}
