import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { generateId } from '@sim/utils/id'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

/**
 * Exercises the real `keychain.node` addon against the real Keychain. Every
 * item it touches has a fresh random name, so no browser's Safe Storage item
 * is ever read.
 */

interface KeychainAddon {
  readGenericPassword: (service: string, account: string) => Promise<Record<string, unknown>>
}

const ADDON_PATH = resolve(__dirname, '../../../dist/native/keychain.node')
const ERR_SEC_ITEM_NOT_FOUND = -25300

const loadAddon = () => createRequire(__filename)(ADDON_PATH) as KeychainAddon

describe.skipIf(process.platform !== 'darwin')('keychain addon', () => {
  /**
   * Puts a throwaway keychain on the user search list, so this runs only where
   * it is asked for: the macOS CI job that packages the app. Items `security`
   * creates carry its partition list, so the test runner's own code-signing
   * partition is added; without it macOS prompts even for an `-A` item. It
   * runs first: Security caches the search list on a process's first lookup.
   */
  describe.skipIf(process.env.SIM_KEYCHAIN_ITEM_TEST !== '1')('with a throwaway item', () => {
    const service = `Sim Test ${generateId()}`
    const account = `sim-test-${generateId()}`
    const password = `pässwörd-${generateId()}`
    const keychainPassword = generateId()
    let directory = ''
    let keychain = ''
    let searchList: string[] = []

    const security = (...args: string[]) =>
      execFileSync('/usr/bin/security', args, { encoding: 'utf8', timeout: 30_000 })

    function runnerPartition(): string {
      const signature = spawnSync('/usr/bin/codesign', ['-dv', '--verbose=2', process.execPath], {
        encoding: 'utf8',
      }).stderr
      const team = /^TeamIdentifier=(.+)$/m.exec(signature)?.[1]
      if (team && team !== 'not set') return `teamid:${team}`
      const cdhash = /^CDHash=(.+)$/m.exec(signature)?.[1]
      if (!cdhash) throw new Error('Could not read the test runner code signature')
      return `cdhash:${cdhash}`
    }

    beforeAll(() => {
      directory = mkdtempSync(join(tmpdir(), 'sim-keychain-test-'))
      keychain = join(directory, 'sim-test.keychain-db')
      searchList = [...security('list-keychains', '-d', 'user').matchAll(/"([^"]+)"/g)].map(
        (match) => match[1]
      )
      security('create-keychain', '-p', keychainPassword, keychain)
      security('unlock-keychain', '-p', keychainPassword, keychain)
      security('list-keychains', '-d', 'user', '-s', keychain, ...searchList)
      security('add-generic-password', '-s', service, '-a', account, '-w', password, '-A', keychain)
      security(
        'set-generic-password-partition-list',
        '-S',
        `apple-tool:,apple:,${runnerPartition()}`,
        '-s',
        service,
        '-k',
        keychainPassword,
        keychain
      )
      security('find-generic-password', '-s', service, '-a', account)
    })

    afterAll(() => {
      security('list-keychains', '-d', 'user', '-s', ...searchList)
      security('delete-keychain', keychain)
      rmSync(directory, { recursive: true, force: true })
    })

    it('reads the password in-process, byte for byte', async () => {
      await expect(loadAddon().readGenericPassword(service, account)).resolves.toEqual({
        status: 'found',
        password,
      })
    })

    it('does not match an item by service alone', async () => {
      await expect(
        loadAddon().readGenericPassword(service, `${account}-other`)
      ).resolves.toMatchObject({ status: 'missing' })
    })
  })

  it('reports an item that does not exist as missing, without prompting', async () => {
    const result = await loadAddon().readGenericPassword(
      `Sim Test ${generateId()}`,
      `sim-test-${generateId()}`
    )
    expect(result).toEqual({ status: 'missing', code: ERR_SEC_ITEM_NOT_FOUND })
  })

  it('rejects arguments that are not strings', () => {
    const addon = loadAddon() as unknown as Record<string, (...args: unknown[]) => unknown>
    expect(() => addon.readGenericPassword('service')).toThrow(TypeError)
    expect(() => addon.readGenericPassword('service', 42)).toThrow(TypeError)
  })
})
