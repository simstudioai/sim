const frame = document.querySelector('iframe')
const offline = document.getElementById('offline')
const retry = document.getElementById('retry')
const home = new URL(frame.dataset.src)
let initialized = false

// Chrome's most visited sites, read only once the person turns them on from this page: Chrome
// asks for the permission from a click here, never from Sim Home inside the frame.
const MOST_VISITED = { permissions: ['topSites'] }
const TOP_SITES_MAX = 8
const showMostVisited = document.getElementById('most-visited')
let homeWantsTopSites = false

function loadHome() {
  initialized = false
  homeWantsTopSites = false
  showMostVisited.hidden = true
  // A fragment-only navigation would leave a stalled document in place.
  if (frame.hasAttribute('src')) home.searchParams.set('reload', String(Date.now()))
  frame.src = home.href
}
retry.addEventListener('click', loadHome)

function topSite({ url, title }) {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    if (parsed.username || parsed.password || url.length > 2048) return null
  } catch {
    return null
  }
  return { url, title: typeof title === 'string' ? title.slice(0, 512) : '' }
}

async function sendTopSites() {
  if (!homeWantsTopSites) return
  const granted = await chrome.permissions.contains(MOST_VISITED).catch(() => false)
  // Home may have let go while the permission was read.
  if (!homeWantsTopSites) return
  showMostVisited.hidden = granted
  const sites = granted
    ? (await chrome.topSites.get().catch(() => []))
        .map(topSite)
        .filter(Boolean)
        .slice(0, TOP_SITES_MAX)
    : []
  // Home may have let go, or the permission been revoked, while the sites were read.
  if (!homeWantsTopSites) return
  if (granted && !(await chrome.permissions.contains(MOST_VISITED).catch(() => false))) return
  if (!homeWantsTopSites) return
  frame.contentWindow?.postMessage(
    { channel: 'sim-extension', version: 1, type: 'top-sites', sites },
    home.origin
  )
}

showMostVisited.addEventListener('click', async () => {
  const granted = await chrome.permissions.request(MOST_VISITED).catch(() => false)
  if (granted) void sendTopSites()
})
chrome.permissions.onAdded.addListener(() => void sendTopSites())
chrome.permissions.onRemoved.addListener(() => void sendTopSites())

window.addEventListener('message', (event) => {
  if (event.source !== frame.contentWindow || event.origin !== home.origin) return
  const data = event.data
  if (data?.channel !== 'sim-extension' || data.version !== 1) return
  if (data.type === 'top-sites-request') {
    homeWantsTopSites = true
    void sendTopSites()
    return
  }
  if (data.type === 'top-sites-release') {
    homeWantsTopSites = false
    showMostVisited.hidden = true
    return
  }
  if (data.type !== 'theme') return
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
