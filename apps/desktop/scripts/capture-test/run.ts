/**
 * Answers how call-audio capture behaves on this Mac, with a person clicking the permission
 * prompts: which way of asking works, what macOS shows, whether sound really arrives, and what
 * survives a device change and sleep.
 *
 *   bun run capture-test            # build the test app, run it, print the report
 *   bun run capture-test --denied   # the same, for clicking Don't Allow on every prompt
 *   bun run capture-test --check    # check that the app starts; asks for and records nothing
 *
 * macOS gives audio permissions to the process responsible for the request, so an app started
 * from a terminal would test the terminal. This packages one with its own name and bundle id and
 * opens it through Launch Services, which makes it responsible for itself. Every run starts from
 * macOS's first prompt and leaves nothing behind but its report, however it ends. It needs no
 * secrets, blocks all network access, and keeps only levels and counts, never sound.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { sleep } from '@sim/utils/helpers'

const BUNDLE_ID = 'ai.sim.desktop.capture-test'
const NAME = 'Sim Capture Test'
const MIC_REASON = 'Sim Capture Test measures how loud your microphone is. It saves no sound.'
const AUDIO_REASON =
  'Sim Capture Test measures how loud the sound on this Mac is. It saves no sound.'

const FLAGS = { '--check': 'check', '--denied': 'denied' } as const
const [flag, ...extra] = process.argv.slice(2)
const mode = flag === undefined ? 'full' : FLAGS[flag as keyof typeof FLAGS]

const DESKTOP_DIR = join(import.meta.dirname, '..', '..')
const OUT_DIR = join(DESKTOP_DIR, 'dist', 'capture-test')
const APP_PATH = join(OUT_DIR, `${NAME}.app`)
const USER_DATA = join(OUT_DIR, 'user-data')
/** The app works this out from where it is, so that it still can if macOS reopens it. */
const REPORT_PATH = join(OUT_DIR, `report-${mode}.json`)
const SUMMARY_PATH = join(OUT_DIR, `report-${mode}.md`)
const MODE_PATH = join(APP_PATH, 'Contents', 'Resources', 'app', 'mode.json')

/** Runs a tool that has nothing to say unless it fails. */
function quietly(command: string, args: string[]): void {
  execFileSync(command, args, { stdio: ['ignore', 'ignore', 'pipe'] })
}

/** The unpackaged Electron this workspace is pinned to, downloaded if it is not here yet. */
function electronApp(): string {
  const electronDir = dirname(createRequire(import.meta.url).resolve('electron/package.json'))
  const path = join(electronDir, 'dist', 'Electron.app')
  if (!existsSync(path))
    execFileSync('node', [join(electronDir, 'install.js')], { stdio: 'inherit' })
  return path
}

function setPlist(plist: string, key: string, type: '-string' | '-bool', value: string): void {
  quietly('plutil', ['-replace', key, type, value, plist])
}

function buildApp(): void {
  mkdirSync(OUT_DIR, { recursive: true })
  quietly('cp', ['-Rc', electronApp(), APP_PATH])

  const contents = join(APP_PATH, 'Contents')
  rmSync(join(contents, 'Resources', 'default_app.asar'))
  cpSync(join(import.meta.dirname, 'app'), join(contents, 'Resources', 'app'), { recursive: true })
  writeFileSync(MODE_PATH, JSON.stringify({ mode }))

  const plist = join(contents, 'Info.plist')
  setPlist(plist, 'CFBundleIdentifier', '-string', BUNDLE_ID)
  setPlist(plist, 'CFBundleName', '-string', NAME)
  setPlist(plist, 'CFBundleDisplayName', '-string', NAME)
  setPlist(plist, 'NSMicrophoneUsageDescription', '-string', MIC_REASON)
  setPlist(plist, 'NSAudioCaptureUsageDescription', '-string', AUDIO_REASON)

  // The shipping app's own entitlements. An ad-hoc signature has no team, so the hardened runtime
  // would refuse Electron's frameworks without the extra one.
  const entitlements = join(OUT_DIR, 'entitlements.plist')
  cpSync(join(DESKTOP_DIR, 'build', 'entitlements.mac.plist'), entitlements)
  setPlist(
    entitlements,
    'com\\.apple\\.security\\.cs\\.disable-library-validation',
    '-bool',
    'true'
  )
  quietly('codesign', [
    ...['--force', '--deep', '--options', 'runtime'],
    ...['--entitlements', entitlements, '--sign', '-', APP_PATH],
  ])
  rmSync(entitlements)
}

/** Closes the app if it is open, this run's or one left by a run that was killed. */
function closeApp(): void {
  // By path, which no other app has.
  spawnSync('pkill', ['-f', join(APP_PATH, 'Contents', 'MacOS')])
  while (spawnSync('pgrep', ['-f', APP_PATH]).status === 0) spawnSync('sleep', ['0.2'])
}

/** Removes the app and everything macOS keeps for it, permissions included. */
function cleanUp(): void {
  closeApp()
  // Each fails when there is nothing to remove. Permissions go first, while macOS knows the app.
  spawnSync('tccutil', ['reset', 'All', BUNDLE_ID], { stdio: 'ignore' })
  spawnSync('defaults', ['delete', BUNDLE_ID], { stdio: 'ignore' })
  const library = join(homedir(), 'Library')
  for (const path of [
    APP_PATH,
    USER_DATA,
    join(library, 'Preferences', `${BUNDLE_ID}.plist`),
    join(library, 'Saved Application State', `${BUNDLE_ID}.savedState`),
  ]) {
    rmSync(path, { recursive: true, force: true })
  }
}

const FULL_STEPS = `
Before you start:
  1. Use the Mac's own speakers, at about half volume, with other sound off.
  2. Have AirPods (or any other headset) nearby, not connected.

The app then tells you what to do, one step at a time. It plays some speech and takes about
five minutes. Read each macOS prompt, allow it, then answer the question about it in the app.
If macOS asks to quit and reopen the app, choose Later.
`
const DENIED_STEPS = `
Click Don't Allow on every macOS prompt. It takes about a minute.
`

if (process.platform !== 'darwin' || !mode || extra.length > 0) {
  console.error('Usage, on macOS: bun run capture-test [--check | --denied]')
  process.exit(1)
}

cleanUp()
for (const path of [REPORT_PATH, SUMMARY_PATH]) rmSync(path, { force: true })
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(signal, () => {
    cleanUp()
    process.exit(1)
  })
}
try {
  buildApp()
  if (mode !== 'check') console.log(mode === 'full' ? FULL_STEPS : DENIED_STEPS)
  const background = mode === 'check' ? ['-g', '-j'] : []
  const opened = spawn('open', ['-W', '-n', ...background, APP_PATH], { stdio: 'inherit' })
  await once(opened, 'exit')
  // macOS itself may have quit it, to open it again with a new permission.
  while (spawnSync('pgrep', ['-f', APP_PATH]).status === 0) await sleep(500)
} finally {
  cleanUp()
}

if (!existsSync(SUMMARY_PATH)) {
  console.error('The app closed before finishing a step. Run the same command again.')
  process.exit(1)
}
console.log(readFileSync(SUMMARY_PATH, 'utf8'))
console.log(`Saved to ${SUMMARY_PATH} and ${REPORT_PATH}`)
