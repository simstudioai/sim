import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { app } from 'electron'

const execFileAsync = promisify(execFile)

const OPEN_TIMEOUT_MS = 15_000
const PLIST_READ_TIMEOUT_MS = 5_000

/**
 * The bundle identifier of the app macOS opens web links with, or null when
 * it cannot be told. Read on every call: the user can change it at any time.
 */
export async function defaultBrowserBundleId(): Promise<string | null> {
  try {
    const { path } = await app.getApplicationInfoForProtocol('https://')
    if (!path) return null
    const { stdout } = await execFileAsync(
      '/usr/bin/plutil',
      ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', join(path, 'Contents', 'Info.plist')],
      { timeout: PLIST_READ_TIMEOUT_MS }
    )
    return stdout.trim() || null
  } catch {
    return null
  }
}

/**
 * Opens `url` in one profile of an installed Chromium-family browser.
 *
 * `-n` launches a fresh instance whose command line Chromium's process
 * singleton forwards to the running browser; without it a running browser
 * drops `--args` and opens the page in whichever profile was last active.
 */
export async function openInBrowserProfile(
  bundleId: string,
  profileDirectory: string,
  url: string
): Promise<void> {
  await execFileAsync(
    '/usr/bin/open',
    ['-n', '-b', bundleId, '--args', `--profile-directory=${profileDirectory}`, url],
    { timeout: OPEN_TIMEOUT_MS }
  )
}
