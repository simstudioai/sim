const frame = document.querySelector('iframe')
const offline = document.getElementById('offline')
const retry = document.getElementById('retry')
const home = new URL(frame.dataset.src)
let initialized = false

function loadHome() {
  initialized = false
  // A fragment-only navigation would leave a stalled document in place.
  if (frame.hasAttribute('src')) home.searchParams.set('reload', String(Date.now()))
  frame.src = home.href
}
retry.addEventListener('click', loadHome)
window.addEventListener('message', (event) => {
  if (event.source !== frame.contentWindow || event.origin !== home.origin) return
  const data = event.data
  if (data?.channel !== 'sim-extension' || data.version !== 1 || data.type !== 'theme') return
  if (data.theme !== 'light' && data.theme !== 'dark') return
  document.documentElement.style.colorScheme = data.theme
  initialized = true
})

function updateConnection() {
  offline.hidden = navigator.onLine
  frame.hidden = !navigator.onLine
  retry.disabled = !navigator.onLine
  if (navigator.onLine && !initialized) loadHome()
}
// Chrome copies sessionStorage on tab duplication. Scope drafts to this tab
// without sending a browser tab identifier to the server.
async function start() {
  const tab = await chrome.tabs.getCurrent().catch(() => undefined)
  home.hash = `tab=${tab?.id ?? performance.timeOrigin}`
  window.addEventListener('online', updateConnection)
  window.addEventListener('offline', updateConnection)
  updateConnection()
}
void start()

document.getElementById('restore').addEventListener('click', () => {
  chrome.management.uninstallSelf({ showConfirmDialog: true }, () => {
    // Chrome also reports cancellation here. Leave Home intact in either case.
    void chrome.runtime.lastError
  })
})
