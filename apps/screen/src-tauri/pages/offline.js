// The app's own page, in the hub window's place while the hub can't be reached. The app puts the
// words here (window.__WORDS__, then say()) and keeps asking the hub by itself; this page can
// call nothing.
/* global window, document, setTimeout, clearTimeout */
const $ = (id) => document.getElementById(id)
let timer = null

window.say = (words) => {
  $('title').textContent = words.title
  $('text').textContent = words.text
  $('hub').textContent = words.hub
}
window.say(window.__WORDS__)

$('again').addEventListener('click', () => {
  clearTimeout(timer)
  $('result').textContent = 'Asking the hub…'
  // The window goes when the hub answers: still here means it hasn't.
  timer = setTimeout(() => {
    $('result').textContent = 'No answer yet.'
  }, 5000)
})
