const { spawn } = require('node:child_process')
const { existsSync, readFileSync, writeFileSync } = require('node:fs')
const { extname, join } = require('node:path')
const {
  app,
  BrowserWindow,
  desktopCapturer,
  ipcMain,
  powerMonitor,
  protocol,
  session,
  systemPreferences,
} = require('electron')

const SCHEME = 'capture-test'
const ORIGIN = `${SCHEME}://pages`
const CONTENT_TYPES = { '.html': 'text/html', '.js': 'text/javascript' }
const SPEECH =
  'This is the other side of the call. The quarterly numbers look good, and the launch is on Tuesday. Please send the notes to everyone after the meeting.'

const { mode } = JSON.parse(readFileSync(join(__dirname, 'mode.json'), 'utf8'))
const checkOnly = mode === 'check'

/** The folder the app was built in. */
const OUT_DIR = join(app.getAppPath(), '..', '..', '..', '..')
const reportPath = join(OUT_DIR, `report-${mode}.json`)
app.setPath('userData', join(OUT_DIR, 'user-data'))

const report = {
  mode,
  finished: false,
  startedAt: new Date().toISOString(),
  macos: process.getSystemVersion(),
  arch: process.arch,
  electron: process.versions.electron,
  chromium: process.versions.chrome,
  permissionRequests: [],
  power: [],
  steps: [],
}

/** macOS may quit the app and open it again for a new permission; what was done so far stays. */
if (existsSync(reportPath)) {
  const { steps, permissionRequests, power } = JSON.parse(readFileSync(reportPath, 'utf8'))
  Object.assign(report, { steps, permissionRequests, power, reopened: true })
}

// The same privileges the app's own bundled pages have.
protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true } },
])
// Keeps Chromium from asking for this app's keychain item.
app.commandLine.appendSwitch('use-mock-keychain')

/** How the next screen-share request is answered; each one is a way the recorder could ask. */
let method = null
let speech = null

function macPermissions() {
  return {
    microphone: systemPreferences.getMediaAccessStatus('microphone'),
    screen: systemPreferences.getMediaAccessStatus('screen'),
  }
}

function configureSession(ses) {
  ses.protocol.handle(SCHEME, (request) => {
    const name = new URL(request.url).pathname.slice(1)
    if (name !== 'page.html' && name !== 'page.js') return new Response(null, { status: 404 })
    return new Response(readFileSync(join(__dirname, name)), {
      headers: { 'Content-Type': CONTENT_TYPES[extname(name)] },
    })
  })
  ses.webRequest.onBeforeRequest(({ url }, callback) => {
    callback({ cancel: !url.startsWith(`${ORIGIN}/`) })
  })
  ses.setPermissionRequestHandler((_contents, permission, callback, details) => {
    const mediaTypes = details.mediaTypes ?? null
    report.permissionRequests.push({ permission, mediaTypes })
    const wanted = permission === 'media' || permission === 'display-capture'
    if (!wanted) return callback(false)
    // Sound only, as the recorder asks for: never the camera.
    if (mediaTypes?.includes('video')) return callback(false)
    // Only the microphone needs macOS's own say; sharing this Mac's sound asks no more.
    if (permission === 'display-capture' || !mediaTypes?.includes('audio')) return callback(true)
    if (checkOnly) return callback(false)
    systemPreferences.askForMediaAccess('microphone').then(callback, () => callback(false))
  })
  ses.setPermissionCheckHandler((_contents, permission, _origin, details) =>
    permission === 'media' ? details.mediaType !== 'video' : permission === 'display-capture'
  )
  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    report.permissionRequests.push({
      displayMedia: method,
      videoRequested: request.videoRequested,
      audioRequested: request.audioRequested,
    })
    if (checkOnly) return callback(null)
    if (method === 'audio-only') return callback({ audio: 'loopback' })
    if (method === 'own-window') return callback({ video: request.frame, audio: 'loopback' })
    const [screen] = await desktopCapturer.getSources({ types: ['screen'] }).catch(() => [])
    callback(screen ? { video: screen, audio: 'loopback' } : null)
  })
}

function summary() {
  const lines = [
    `# Sim capture test (${report.mode})`,
    '',
    `macOS ${report.macos} (${report.arch}), Electron ${report.electron}, Chromium ${report.chromium}`,
    '',
  ]
  if (!report.finished) lines.push('**Stopped before the end.**', '')
  if (report.reopened) lines.push('macOS quit and reopened the app.', '')
  for (const { title, answer, result } of report.steps) {
    lines.push(`## ${title}`)
    if (answer) lines.push(`macOS asked: ${answer}`)
    for (const [key, value] of Object.entries(result)) {
      lines.push(`- ${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
    }
    lines.push('')
  }
  lines.push('## Permission requests Electron reported')
  for (const request of report.permissionRequests) lines.push(`- ${JSON.stringify(request)}`)
  return `${lines.join('\n')}\n`
}

function save() {
  writeFileSync(reportPath, JSON.stringify(report, null, 2))
  writeFileSync(reportPath.replace(/\.json$/, '.md'), summary())
}

function stopSpeech() {
  speech?.kill()
  speech = null
}

ipcMain.handle('mode', () => mode)
ipcMain.handle('method', (_event, next) => {
  method = next
})
ipcMain.handle('permissions', macPermissions)
ipcMain.handle('power', () => report.power)
ipcMain.handle('speech', (_event, on) => {
  stopSpeech()
  if (on) speech = spawn('/usr/bin/say', ['-r', '160', `${SPEECH} ${SPEECH} ${SPEECH}`])
})
ipcMain.handle('step', (_event, step) => {
  report.steps.push({ ...step, permissions: macPermissions() })
  save()
})
ipcMain.handle('done', () => {
  report.finished = true
  save()
  app.quit()
})

app.whenReady().then(() => {
  for (const event of ['suspend', 'resume']) {
    powerMonitor.on(event, () => report.power.push({ event, at: Date.now() }))
  }
  if (checkOnly) app.dock?.hide()
  const ses = session.fromPartition('capture-test')
  configureSession(ses)
  const win = new BrowserWindow({
    width: 640,
    height: 620,
    show: !checkOnly,
    title: 'Sim Capture Test',
    webPreferences: {
      session: ses,
      preload: join(__dirname, 'preload.cjs'),
      backgroundThrottling: false,
    },
  })
  if (checkOnly) {
    // Every screen-share request is refused before any capture starts, so nothing is asked for.
    win.webContents.once('did-finish-load', async () => {
      await win.webContents.executeJavaScript('window.runCheck()', true)
    })
  }
  void win.loadURL(`${ORIGIN}/page.html`)
})
app.on('window-all-closed', () => app.quit())
app.on('will-quit', stopSpeech)
