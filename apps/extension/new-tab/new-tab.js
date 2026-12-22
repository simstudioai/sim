const frame = document.querySelector('iframe')
const offline = document.getElementById('offline')
const retry = document.getElementById('retry')
const origin = new URL(frame.dataset.src).origin
let waiting

function loadHome() {
  retry.hidden = true
  frame.src = frame.dataset.src
  waiting = setTimeout(() => {
    retry.hidden = false
  }, 15000)
}
retry.addEventListener('click', loadHome)
window.addEventListener('message', (event) => {
  if (event.source !== frame.contentWindow || event.origin !== origin) return
  const data = event.data
  if (data?.channel !== 'sim-extension' || data.version !== 1 || data.type !== 'theme') return
  if (data.theme !== 'light' && data.theme !== 'dark') return
  document.documentElement.style.colorScheme = data.theme
  clearTimeout(waiting)
  retry.hidden = true
})

function updateConnection() {
  offline.hidden = navigator.onLine
  frame.hidden = !navigator.onLine
  if (navigator.onLine && !frame.hasAttribute('src')) loadHome()
}
window.addEventListener('online', updateConnection)
window.addEventListener('offline', updateConnection)
updateConnection()

document.getElementById('restore').addEventListener('click', () => {
  chrome.management.uninstallSelf({ showConfirmDialog: true }, () => {
    // Chrome also reports cancellation here. Leave Home intact in either case.
    void chrome.runtime.lastError
  })
})
