import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readManagedBoolean } from '@/main/managed-preferences'

const DOMAIN = 'ai.sim.desktop'

/** Writes a binary plist, the format profile-installed preferences use. */
function writePlist(file: string, entries: Record<string, string>): void {
  for (const [key, value] of Object.entries(entries)) {
    execFileSync('/usr/bin/defaults', ['write', file, key, ...value.split(' ')])
  }
  execFileSync('/usr/bin/plutil', ['-convert', 'binary1', file])
}

describe.skipIf(process.platform !== 'darwin')('readManagedBoolean', () => {
  let root: string
  let directory: string
  let computer: string
  const read = (domain = DOMAIN) =>
    readManagedBoolean(domain, 'disableAutoUpdates', { managed: directory, computer })

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'managed-preferences-'))
    directory = join(root, 'Managed Preferences')
    computer = join(root, 'Preferences')
    mkdirSync(join(directory, userInfo().username), { recursive: true })
    mkdirSync(computer)
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('reads a computer-wide boolean', () => {
    writePlist(join(directory, `${DOMAIN}.plist`), { disableAutoUpdates: '-bool true' })

    expect(read()).toBe(true)
  })

  it('lets a per-user profile override the computer-wide one', () => {
    writePlist(join(directory, `${DOMAIN}.plist`), { disableAutoUpdates: '-bool true' })
    writePlist(join(directory, userInfo().username, `${DOMAIN}.plist`), {
      disableAutoUpdates: '-bool false',
    })

    expect(read()).toBe(false)
  })

  it('falls back to the computer-wide /Library/Preferences an install script writes', () => {
    writePlist(join(computer, `${DOMAIN}.plist`), { disableAutoUpdates: '-bool true' })

    expect(read()).toBe(true)
  })

  it('lets a configuration profile override /Library/Preferences', () => {
    writePlist(join(computer, `${DOMAIN}.plist`), { disableAutoUpdates: '-bool true' })
    writePlist(join(directory, `${DOMAIN}.plist`), { disableAutoUpdates: '-bool false' })

    expect(read()).toBe(false)
  })

  it('treats a non-boolean value as unset', () => {
    writePlist(join(directory, `${DOMAIN}.plist`), { disableAutoUpdates: '-string true' })

    expect(read()).toBeNull()
  })

  it('treats a missing key, a missing file, or an unreadable file as unset', () => {
    writePlist(join(directory, `${DOMAIN}.plist`), { somethingElse: '-bool true' })
    writeFileSync(join(directory, userInfo().username, `${DOMAIN}.plist`), 'not a plist')

    expect(read()).toBeNull()
    expect(read('ai.sim.other')).toBeNull()
  })
})
