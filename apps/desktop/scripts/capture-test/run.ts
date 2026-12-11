/**
 * Answers how call-audio capture behaves on this Mac, with a person clicking the permission
 * prompts: which way of asking works, what macOS shows, whether sound really arrives, and what
 * survives a device change and sleep.
 *
 *   bun run capture-test            # build the test app, run it, print the report
 *   bun run capture-test --denied   # then again, clicking Don't Allow on every prompt
 *   bun run capture-test --check    # build it and check it starts; asks for and records nothing
 *
 * macOS gives audio permissions to the process responsible for the request, so an app started
 * from a terminal would test the terminal. This packages one with its own name and bundle id and
 * opens it through Launch Services, which makes it responsible for itself. Its permissions are
 * reset first, so every run starts from macOS's first prompt. It needs no secrets, blocks all
 * network access, and keeps only levels and counts, never sound.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const BUNDLE_ID = 'ai.sim.desktop.capture-test'
const NAME = 'Sim Capture Test'
const MIC_REASON = 'Sim Capture Test measures how loud your microphone is. It saves no sound.'
const AUDIO_REASON =
  'Sim Capture Test measures how loud the sound on this Mac is. It saves no sound.'

const DESKTOP_DIR = join(import.meta.dirname, '..', '..')
const OUT_DIR = join(DESKTOP_DIR, 'dist', 'capture-test')
const APP_PATH = join(OUT_DIR, `${NAME}.app`)
const REPORT_PATH = join(OUT_DIR, 'report.json')
const SUMMARY_PATH = join(OUT_DIR, 'report.md')

function quietly(command: string, args: string[]): void {
  execFileSync(command, args, { stdio: ['ignore', 'ignore', 'inherit'] })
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
  rmSync(OUT_DIR, { recursive: true, force: true })
  mkdirSync(OUT_DIR, { recursive: true })
  quietly('cp', ['-Rc', electronApp(), APP_PATH])

  const contents = join(APP_PATH, 'Contents')
  rmSync(join(contents, 'Resources', 'default_app.asar'))
  cpSync(join(import.meta.dirname, 'app'), join(contents, 'Resources', 'app'), { recursive: true })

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
  execFileSync('codesign', [
    ...['--force', '--deep', '--options', 'runtime'],
    ...['--entitlements', entitlements, '--sign', '-', APP_PATH],
  ])
}

const mode = process.argv.slice(2).find((arg) => arg === '--check' || arg === '--denied')

if (process.platform !== 'darwin') {
  console.error('The capture test runs on macOS only.')
  process.exit(1)
}

// A rebuilt app is a different app to macOS, so `--denied` reuses the one already built.
if (mode !== '--denied' || !existsSync(APP_PATH)) buildApp()
for (const path of [REPORT_PATH, SUMMARY_PATH]) rmSync(path, { force: true })
// Fails when macOS has never heard of the app, which is the state being asked for.
spawnSync('tccutil', ['reset', 'All', BUNDLE_ID], { stdio: 'ignore' })

if (!mode) {
  console.log(`
Before you start:
  1. Use the Mac's own speakers, at about half volume, with other sound off.
  2. Have AirPods (or any other headset) nearby, not connected.

The app then tells you what to do, one step at a time. It plays some speech and takes about
five minutes. Read each macOS prompt, then answer the question about it in the app. Allow
everything. If macOS asks to quit and reopen the app, choose Later.
`)
}

execFileSync('open', [
  ...['-W', '-n', ...(mode === '--check' ? ['-g', '-j'] : []), '-a', APP_PATH, '--args'],
  ...[`--report=${REPORT_PATH}`, ...(mode ? [mode] : [])],
])

if (!existsSync(SUMMARY_PATH)) {
  console.error('The app closed without writing a report. Run the command again.')
  process.exit(1)
}
console.log(readFileSync(SUMMARY_PATH, 'utf8'))
console.log(`Saved to ${SUMMARY_PATH} and ${REPORT_PATH}`)
