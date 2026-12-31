import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readManagedBoolean } from '@/main/managed-preferences'

vi.mock('@/main/windows-helper', () => import('@/test/windows-helper-mock'))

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

/** Against the real registry, on CI only: writing its policy keys takes an administrator. */
describe.runIf(process.platform === 'win32' && process.env.CI)(
  'readManagedBoolean on Windows',
  () => {
    const domain = `ai.sim.desktop.test-${process.pid}`
    const machine = `HKLM\\Software\\Policies\\${domain}`
    const user = `HKCU\\Software\\Policies\\${domain}`
    const own = `HKCU\\Software\\${domain}`
    const read = () => readManagedBoolean(domain, 'disableAutoUpdates')
    const reg = (...args: string[]) => execFileSync('reg.exe', args, { stdio: 'ignore' })
    const write = (key: string, value: string, type = 'REG_DWORD') =>
      reg('add', key, '/v', 'disableAutoUpdates', '/t', type, '/d', value, '/f')

    afterEach(() => {
      for (const key of [machine, user, own]) {
        try {
          reg('delete', key, '/f')
        } catch {}
      }
    })

    it("reads a user's policy, and lets the machine's override it", () => {
      write(user, '1')
      expect(read()).toBe(true)

      write(machine, '0')
      expect(read()).toBe(false)
    })

    it('ignores a value outside the policy keys, which the user could write', () => {
      write(own, '1')

      expect(read()).toBeNull()
    })

    it('treats a value that is not 1 or 0 as unset', () => {
      write(machine, 'true', 'REG_SZ')
      expect(read()).toBeNull()

      write(machine, '2')
      expect(read()).toBeNull()
    })
  }
)
