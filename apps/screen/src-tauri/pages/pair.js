// The pair window's only script. It hands the address and the code to Rust (the `pair` command,
// allowed to this window alone) and shows what comes back: the device's name or what went wrong.
// The device token stays in Rust and the key store.
/* global window, document */
const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args)

const form = document.getElementById('form')
const hub = document.getElementById('hub')
const code = document.getElementById('code')
const go = document.getElementById('go')
const result = document.getElementById('result')
const notice = document.getElementById('notice')

invoke('pair_info').then((info) => {
  if (info.hub) hub.value = info.hub
  if (info.notice) {
    notice.textContent = info.notice
    notice.hidden = false
  }
  ;(hub.value ? code : hub).focus()
})

form.addEventListener('submit', (e) => {
  e.preventDefault()
  go.disabled = true
  result.className = 'result'
  result.textContent = 'Pairing…'
  invoke('pair', { hub: hub.value, code: code.value })
    .then((name) => {
      result.textContent = `Paired as ${name}.`
    })
    .catch((err) => {
      result.className = 'result error'
      result.textContent = String(err)
      go.disabled = false
    })
})
