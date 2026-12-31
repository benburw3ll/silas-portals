// The pair window's only script. It asks Rust to look for the hub (`find_hub`) until one answers,
// shows the one thing to do next, and hands the hub and the code to Rust (`pair`). Its commands
// are allowed to this window alone. The device token stays in Rust and the key store: what comes
// back is the device's name, or what went wrong.
/* global window, document */
const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args)
const $ = (id) => document.getElementById(id)

/** How long between two looks, while nothing is found. */
const AGAIN_MS = 3000
/** Looks with no hub before the page says what to check. */
const PATIENCE = 3

const TURN_ON = {
  signedOut: [
    'Sign in to Tailscale',
    'Use the same account as on the PC. This window goes on by itself once you are in.',
  ],
  stopped: [
    'Turn Tailscale on',
    'It is installed and off. This window goes on by itself once it is connected.',
  ],
  approval: [
    'Approve this Mac in Tailscale',
    "It is signed in and waits for an OK: approve it under Machines in Tailscale's admin page.",
  ],
}

const sections = ['getTailscale', 'turnOn', 'looking', 'found', 'typed']
const result = $('result')
let timer = null
let looks = 0
let busy = false
/** The owner chose to type the address. */
let typing = false
/** The hubs on offer. One is added when it answers and never taken away or swapped under a code. */
let offered = []

function show(step) {
  for (const id of sections) $(id).hidden = id !== step
  $('switch').textContent = typing ? 'Look for the PC instead' : 'Type the address instead'
}

function say(text, error) {
  result.className = error ? 'result error' : 'result'
  result.textContent = text
}

function showStep(found) {
  if (found.step === 'turnOn') {
    const [title, text] = TURN_ON[found.why]
    $('turn-on-title').textContent = title
    $('turn-on-text').textContent = text
  }
  if (found.step === 'looking' && looks > PATIENCE) {
    $('looking-text').textContent =
      'Your PC has not answered yet. Check that it is awake, that Silas Portals is running, and that it is signed in to the same Tailscale account. This window keeps looking.'
  }
  show(found.step)
}

/** Offers what answered, by its whole address: the short name alone could be another machine's. */
function offer(hubs) {
  const fresh = hubs.filter((hub) => !offered.some((o) => o.address === hub.address))
  if (fresh.length === 0) return
  const first = offered.length === 0
  offered.push(...fresh)
  for (const hub of fresh) {
    const option = document.createElement('option')
    option.value = hub.address
    option.textContent = hub.address.replace('https://', '')
    $('found-hub').append(option)
  }
  $('found-pick').hidden = offered.length === 1
  $('found-name').hidden = offered.length > 1
  $('found-name').textContent = offered[0].address.replace('https://', '')
  show('found')
  if (first) $('found-code').focus()
}

/**
 * Looks, and looks again until the owner types the address. Also once a hub is found: the PC may
 * have been asleep while another machine answered.
 */
function look() {
  clearTimeout(timer)
  looks += 1
  invoke('find_hub')
    .catch(() => ({ step: 'looking' }))
    .then((found) => {
      if (typing) return
      if (found.step === 'found') offer(found.hubs)
      else if (offered.length === 0) showStep(found)
      clearTimeout(timer)
      timer = setTimeout(look, AGAIN_MS)
    })
}

function pair(form, hub, code) {
  if (busy) return
  busy = true
  const button = form.querySelector('button[type=submit]')
  button.disabled = true
  say('Pairing…')
  invoke('pair', { hub, code })
    .then((name) => say(`Paired as ${name}.`))
    .catch((err) => {
      say(String(err), true)
      button.disabled = false
    })
    .finally(() => {
      busy = false
    })
}

$('found-form').addEventListener('submit', (e) => {
  e.preventDefault()
  pair(e.target, $('found-hub').value, $('found-code').value)
})
$('typed-form').addEventListener('submit', (e) => {
  e.preventDefault()
  pair(e.target, $('typed-hub').value, $('typed-code').value)
})

for (const button of document.querySelectorAll('[data-open]')) {
  button.addEventListener('click', () => {
    say('')
    invoke('open_outside', { what: button.dataset.open }).catch((err) => say(String(err), true))
  })
}

$('switch').addEventListener('click', () => {
  typing = !typing
  say('')
  if (typing) {
    clearTimeout(timer)
    show('typed')
    $('typed-hub').focus()
  } else {
    looks = 0
    offered = []
    $('found-hub').replaceChildren()
    show('looking')
    look()
  }
})

show('looking')
invoke('pair_info').then((info) => {
  if (info.hub) $('typed-hub').value = info.hub
  if (info.notice) {
    $('notice').textContent = info.notice
    $('notice').hidden = false
  }
})
look()
