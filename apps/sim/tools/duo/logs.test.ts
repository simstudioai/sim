import { describe, expect, it } from 'vitest'
import { duoBlockDevicesTool } from '@/tools/duo/block_devices'
import { duoGetActivityLogsTool } from '@/tools/duo/get_activity_logs'
import { duoGetAuthenticationLogsTool } from '@/tools/duo/get_authentication_logs'
import { duoGetTelephonyLogsTool } from '@/tools/duo/get_telephony_logs'
import { duoListHardwareTokensTool } from '@/tools/duo/list_hardware_tokens'
import { duoUnblockDevicesTool } from '@/tools/duo/unblock_devices'
import { readDuoLogPage } from '@/tools/duo/utils'
import { prepareToolRequest } from '@/tools/request-transport'

const AUTH = {
  accessToken: 'secret',
  domain: 'api-xxxxxxxx.duosecurity.com',
  providerWorkspaceId: 'DIABCDEFGHIJKLMNOPQR',
}

function query(window: Record<string, unknown>) {
  const { url } = prepareToolRequest(duoGetAuthenticationLogsTool, { ...AUTH, ...window })
  return new URL(url).searchParams
}

describe('a Duo log window', () => {
  it.each([
    ['milliseconds', '1700000000000', '1700000060000'],
    ['seconds', '1700000000', '1700000060'],
    ['ISO dates', '2023-11-14T22:13:20Z', '2023-11-14T22:14:20Z'],
  ])('is sent in milliseconds when given in %s', (_name, mintime, maxtime) => {
    const sent = query({ mintime, maxtime })
    expect([sent.get('mintime'), sent.get('maxtime')]).toEqual(['1700000000000', '1700000060000'])
  })

  it.each([
    { mintime: '1700000060000', maxtime: '1700000000000' },
    { mintime: '1700000000000', maxtime: '1700000000000' },
    { mintime: 'yesterday', maxtime: '1700000000000' },
    { maxtime: '1700000000000' },
  ])('is refused when empty, reversed, or unreadable: %j', (window) => {
    expect(() => query(window)).toThrow(/time/)
  })

  it('sends each filter value as its own parameter, in the order Duo signs them', () => {
    const sent = query({
      mintime: '1700000000000',
      maxtime: '1700000060000',
      users: 'DU2, DU1',
      applications: '["DI1"]',
    })
    expect(sent.getAll('users')).toEqual(['DU1', 'DU2'])
    expect(sent.getAll('applications')).toEqual(['DI1'])
  })
})

describe('a page of Duo log events', () => {
  const page = (response: unknown) =>
    readDuoLogPage({ json: async () => ({ stat: 'OK', response }) }, 'authlogs')

  /** Authentication logs give the offset as a pair, the other logs as one string. */
  it.each([
    [['1547486297000', 'af0ba235'], '1547486297000,af0ba235'],
    ['1547486297000,af0ba235', '1547486297000,af0ba235'],
    [undefined, null],
    [[], null],
  ])('reports the next offset %j as %j', async (offset, expected) => {
    const read = await page({ authlogs: [], metadata: { next_offset: offset } })
    expect(read.nextOffset).toBe(expected)
  })

  it.each([{ items: [] }, { authlogs: {} }, []])(
    'errors on a page without its events: %j',
    async (response) => {
      await expect(page(response)).rejects.toThrow(/unexpected response/)
    }
  )
})

describe('duo_list_hardware_tokens', () => {
  /** Duo answers a lookup missing either half with every token. */
  it.each([{ tokenType: 'h6' }, { serial: '123' }, { tokenType: 'h6', serial: ' ' }])(
    'refuses half a lookup: %j',
    (lookup) => {
      expect(() => prepareToolRequest(duoListHardwareTokensTool, { ...AUTH, ...lookup })).toThrow(
        /both the token type and the serial/
      )
    }
  )
})

describe('duo_block_devices and duo_unblock_devices', () => {
  it('send the device keys as the JSON array Duo takes, in the body or the signed query', () => {
    const block = prepareToolRequest(duoBlockDevicesTool, { ...AUTH, compkeys: 'C1, C2' })
    expect(JSON.parse(block.body ?? '')).toEqual({ registered_device_key_list: '["C1","C2"]' })
    const unblock = prepareToolRequest(duoUnblockDevicesTool, { ...AUTH, compkeys: ['C1'] })
    expect(new URL(unblock.url).searchParams.get('registered_device_key_list')).toBe('["C1"]')
    expect(unblock.body).toBeUndefined()
  })

  /** An empty list names no device, so it is refused here rather than sent. */
  it.each(['', ' , ', '[]'])('refuse no device keys: %j', (compkeys) => {
    for (const tool of [duoBlockDevicesTool, duoUnblockDevicesTool]) {
      expect(() => prepareToolRequest(tool, { ...AUTH, compkeys })).toThrow(/at least one/)
    }
  })
})

describe('the Duo log tools', () => {
  /** Duo allows two log requests a minute per account, so a quick retry only spends the second. */
  it.each([duoGetAuthenticationLogsTool, duoGetActivityLogsTool, duoGetTelephonyLogsTool])(
    'never retry $id',
    (tool) => {
      expect(tool.request.retry).toBeUndefined()
    }
  )
})
