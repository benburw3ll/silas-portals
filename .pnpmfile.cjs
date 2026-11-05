// pnpm hook: adjusts one dependency's manifest as pnpm reads it.
// ring-client-api 14.3.0 lists Node ^20 || ^22 || ^24 in "engines", and engineStrict would refuse it
// on Node 26. v0.1's Ring server has run it on Node 26 since 2026-11, so plugins/ring takes it as is.
// Remove this once a ring-client-api release lists Node 26.
module.exports = {
  hooks: {
    readPackage(pkg) {
      if (pkg.name === 'ring-client-api' && pkg.version === '14.3.0') {
        pkg.engines = { ...pkg.engines, node: '>=20' }
      }
      return pkg
    },
  },
}
