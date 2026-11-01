// Ring sign-in: prompts in this console, saves refresh token to token.json (never printed).
import { RingRestClient } from 'ring-client-api/rest-client'
import { saveToken } from './token-store.mjs'
import readline from 'node:readline'

function ask(q, hidden = false) {
  return new Promise((res) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true })
    if (hidden) {
      rl._writeToOutput = (s) => { if (s.includes(q)) rl.output.write(q); else if (!/[\r\n]/.test(s)) rl.output.write('*') }
    }
    rl.question(q, (a) => { rl.close(); if (hidden) process.stdout.write('\n'); res(a.trim()) })
  })
}

console.log('Ring sign-in for the desktop widget. Your details go only to Ring.\n')
const email = await ask('Ring email: ')
const password = await ask('Ring password: ', true)
const client = new RingRestClient({ email, password })
const with2fa = async () => {
  const code = await ask('2FA code: ')
  try { return await client.getAuth(code) } catch { console.log('That code did not work, try again.'); return with2fa() }
}
let auth
try { auth = await client.getCurrentAuth() }
catch (e) {
  if (client.promptFor2fa) { console.log(client.promptFor2fa); auth = await with2fa() }
  else { console.log('Sign-in failed: ' + (e?.message || 'unknown error').replace(/[A-Za-z0-9_\-\.]{40,}/g, '***')); await ask('Press Enter to close'); process.exit(1) }
}
saveToken(auth.refresh_token)
console.log('\nSigned in. Token saved to token.json. You can close this window.')
await ask('Press Enter to close')
process.exit(0)
