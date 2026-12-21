import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { windowsHelperPath } from '@/main/windows-helper'

const logger = createLogger('DesktopManagedPreferences')

/**
 * The root-writable preference folders: where macOS writes what a configuration profile installs,
 * and the computer-wide folder a Jamf or Munki script writes with `sudo defaults write`. Never the
 * user's own `~/Library/Preferences`, which they could edit to opt out.
 */
const ROOT_PREFERENCE_DIRECTORIES = {
  managed: '/Library/Managed Preferences',
  computer: '/Library/Preferences',
}

const PLUTIL_TIMEOUT_MS = 2_000

/** Startup waits for the helper, which takes well under a second; past this, no policy is assumed. */
const POLICY_TIMEOUT_MS = 5_000

/** The boolean at `key` in a plist, or null when the file, the key, or a boolean value is missing. */
function readPlistBoolean(file: string, key: string): boolean | null {
  if (!existsSync(file)) return null
  try {
    const value = execFileSync(
      '/usr/bin/plutil',
      ['-extract', key, 'raw', '-expect', 'bool', '-o', '-', file],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: PLUTIL_TIMEOUT_MS }
    ).trim()
    if (value === 'true') return true
    if (value === 'false') return false
    return null
  } catch (error) {
    // plutil exits non-zero for a missing key and for a non-boolean or unreadable value alike.
    logger.debug('No boolean managed preference', { file, key, error: getErrorMessage(error) })
    return null
  }
}

/** The DWORD (1 or 0) at `key` in a Windows policy for `domain`, or null when none sets it. */
function readWindowsPolicyBoolean(domain: string, key: string): boolean | null {
  try {
    const value = execFileSync(windowsHelperPath(), ['policy', domain, key], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: POLICY_TIMEOUT_MS,
      windowsHide: true,
    }).trim()
    return value === '' ? null : value === 'true'
  } catch (error) {
    logger.warn('Could not read a Windows policy', { domain, key, error: getErrorMessage(error) })
    return null
  }
}

/**
 * A boolean an administrator sets for `domain` (the app's bundle identifier), or null when none is
 * set. On Windows that is a DWORD under `Software\Policies\<domain>`, the machine's before the
 * user's. On macOS it is a root-writable preference. Unlike `systemPreferences.getUserDefault`, which
 * reads the whole NSUserDefaults search list, this never sees a value the user wrote with
 * `defaults write`. A per-user profile wins over a computer-wide one, as in NSUserDefaults, and
 * either wins over `/Library/Preferences`.
 */
export function readManagedBoolean(
  domain: string,
  key: string,
  directories = ROOT_PREFERENCE_DIRECTORIES
): boolean | null {
  if (process.platform === 'win32') return readWindowsPolicyBoolean(domain, key)
  const files = [
    join(directories.managed, `${domain}.plist`),
    join(directories.computer, `${domain}.plist`),
  ]
  try {
    files.unshift(join(directories.managed, userInfo().username, `${domain}.plist`))
  } catch (error) {
    logger.warn('Could not resolve the user for managed preferences', {
      error: getErrorMessage(error),
    })
  }
  for (const file of files) {
    const value = readPlistBoolean(file, key)
    if (value !== null) return value
  }
  return null
}
