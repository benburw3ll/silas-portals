// A throwaway self-signed certificate for the fake store, made at run time and never written to
// disk (#1337): an EC P-256 key from node:crypto and a minimal X.509 v3 certificate for the one
// mapped host, signed with it. The spec's browser runs with --ignore-certificate-errors, so the
// certificate only has to be well formed. Nothing here is a secret worth keeping: the key lives as
// long as the spec's process.
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'

/** DER: a tag, its length, its bytes. */
function der(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts)
  const n = body.length
  const len =
    n < 0x80
      ? Buffer.from([n])
      : n < 0x100
        ? Buffer.from([0x81, n])
        : Buffer.from([0x82, n >> 8, n & 0xff])
  return Buffer.concat([Buffer.from([tag]), len, body])
}

const seq = (...p: Buffer[]) => der(0x30, ...p)
const set = (...p: Buffer[]) => der(0x31, ...p)

function oid(dotted: string): Buffer {
  const [a = 0, b = 0, ...rest] = dotted.split('.').map(Number)
  const bytes = [40 * a + b]
  for (const v of rest) {
    const chunk = [v & 0x7f]
    for (let x = v >> 7; x > 0; x >>= 7) chunk.unshift((x & 0x7f) | 0x80)
    bytes.push(...chunk)
  }
  return der(0x06, Buffer.from(bytes))
}

const utf8 = (s: string) => der(0x0c, Buffer.from(s, 'utf8'))
/** UTCTime, YYMMDDHHMMSSZ. */
const utc = (d: Date) =>
  der(0x17, Buffer.from(`${d.toISOString().slice(2, 19).replace(/\D/g, '')}Z`))
const name = (cn: string) => seq(set(seq(oid('2.5.4.3'), utf8(cn))))

/** A key and a certificate, PEM, for `host`, valid from a day ago for a week. */
export function selfSigned(host: string): { key: string; cert: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const ecdsaSha256 = seq(oid('1.2.840.10045.4.3.2'))
  const now = Date.now()
  const serial = randomBytes(8)
  serial[0] = (serial[0] ?? 0) & 0x7f
  // subjectAltName: dNSName [2] host.
  const san = seq(oid('2.5.29.17'), der(0x04, seq(der(0x82, Buffer.from(host, 'ascii')))))
  const tbs = seq(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, serial),
    ecdsaSha256,
    name('Silas test store'),
    seq(utc(new Date(now - 86_400_000)), utc(new Date(now + 7 * 86_400_000))),
    name(host),
    publicKey.export({ type: 'spki', format: 'der' }),
    der(0xa3, seq(san)),
  )
  const signature = sign('sha256', tbs, { key: privateKey, dsaEncoding: 'der' })
  const certificate = seq(tbs, ecdsaSha256, der(0x03, Buffer.from([0]), signature))
  const pem = (label: string, body: Buffer) =>
    `-----BEGIN ${label}-----\n${(body.toString('base64').match(/.{1,64}/g) ?? []).join('\n')}\n-----END ${label}-----\n`
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    cert: pem('CERTIFICATE', certificate),
  }
}
