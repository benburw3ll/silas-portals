// Writes local-fill.json: one act of the Fresh fill exactly as the portal sends it (#1336), for
// the extension's own tests over the saved pages (apps/extension/test). A plugin test checks that
// the file still equals what `localSteps()` builds, so the two never drift.
// Run: node plugins/amazon/fixtures/acts/make-local-fill.mjs
import { writeFileSync } from 'node:fs'
import { LOCAL_NEVER, LOCAL_PACE_MS, localSteps } from '../../server/local-cart.ts'

const host = 'www.amazon.com'
const brand = 'QW1hem9uIEZyZXNo'
const units = ['B0EXFRESH1', 'B0EXFRESH1', 'B0EXFRESH2']
const out = {
  about:
    'One act of the Amazon portal’s local-market fill, as localSteps() builds it. Invented products. Made by make-local-fill.mjs; never edit by hand.',
  host,
  brand,
  units,
  pace: LOCAL_PACE_MS,
  never: [...LOCAL_NEVER],
  steps: localSteps(host, brand, units),
}
writeFileSync(new URL('./local-fill.json', import.meta.url), `${JSON.stringify(out, null, 2)}\n`)
