const frame = document.querySelector('iframe')
const offline = document.getElementById('offline')
const retry = document.getElementById('retry')
const home = new URL(frame.dataset.src)
let initialized = false

// Sim Home reports its theme once it loads; Reload Sim shows only if it hasn't by then, or offline.
const RELOAD_AFTER_MS = 10_000
let reloadTimer = 0
// theme.js applies the stored theme before the first paint.
const THEME_KEY = 'sim-home-theme'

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
  retry.hidden = true
  clearTimeout(reloadTimer)
  reloadTimer = setTimeout(() => {
    retry.hidden = initialized
  }, RELOAD_AFTER_MS)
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

let topSitesRequest = 0

async function sendTopSites() {
  const request = ++topSitesRequest
  // Home letting go, or a newer request (a request, a permission change), supersedes this one.
  const current = () => homeWantsTopSites && request === topSitesRequest
  if (!current()) return
  const granted = await chrome.permissions.contains(MOST_VISITED).catch(() => false)
  if (!current()) return
  showMostVisited.hidden = granted
  const sites = granted
    ? (await chrome.topSites.get().catch(() => []))
        .map(topSite)
        .filter(Boolean)
        .slice(0, TOP_SITES_MAX)
    : []
  if (!current()) return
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
  localStorage.setItem(THEME_KEY, data.theme)
  initialized = true
  retry.hidden = true
})

function updateConnection() {
  offline.hidden = navigator.onLine
  frame.hidden = !navigator.onLine
  retry.disabled = !navigator.onLine
  if (!navigator.onLine) retry.hidden = false
  else if (!initialized) loadHome()
  else retry.hidden = true
}
// Chrome copies sessionStorage on tab duplication. Scope drafts to this tab
// without sending a browser tab identifier to the server. `most-visited` tells
// Home up front that Most visited is on, so it holds the row for the sites.
async function start() {
  const [tab, mostVisited] = await Promise.all([
    chrome.tabs.getCurrent().catch(() => undefined),
    chrome.permissions.contains(MOST_VISITED).catch(() => false),
  ])
  const hash = new URLSearchParams({ tab: String(tab?.id ?? performance.timeOrigin) })
  if (mostVisited) hash.set('most-visited', '1')
  home.hash = hash.toString()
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
