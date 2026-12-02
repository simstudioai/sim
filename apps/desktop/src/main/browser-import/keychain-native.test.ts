import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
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

  /**
   * Adding an item to the login Keychain and reading it back could prompt on a
   * developer's machine if macOS ever asks about the test runner, so this runs
   * only where it is asked for: the macOS CI job that packages the app.
   */
  describe.skipIf(process.env.SIM_KEYCHAIN_ITEM_TEST !== '1')('with a throwaway item', () => {
    const service = `Sim Test ${generateId()}`
    const account = `sim-test-${generateId()}`
    const password = `pässwörd-${generateId()}`

    beforeAll(() => {
      execFileSync('/usr/bin/security', [
        'add-generic-password',
        '-s',
        service,
        '-a',
        account,
        '-w',
        password,
        '-A',
      ])
    })

    afterAll(() => {
      execFileSync('/usr/bin/security', ['delete-generic-password', '-s', service, '-a', account])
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
})
