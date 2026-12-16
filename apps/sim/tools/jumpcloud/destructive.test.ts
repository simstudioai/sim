import { jsonResponse } from '@sim/testing/helpers/http'
import { describe, expect, it, vi } from 'vitest'
import { runJumpCloudDeviceAction } from '@/lib/internal/jumpcloud/operations/device-action'
import { jumpcloudRunCommandTool } from '@/tools/jumpcloud'

const FIELDS = {
  accessToken: 'jca_key',
  userId: 'user1',
  deviceId: 'device1',
  commandId: 'command1',
  deviceIds: 'device1',
}

const MAC_MDM = { vendor: 'internal', internal: { deviceId: 'mdmDevice1' } }

describe('JumpCloud destructive operations', () => {
  it.each([undefined, '', ' , ', '[]', [], 'device1,*'])(
    'never sends a command for device list %j',
    (deviceIds) => {
      expect(() =>
        jumpcloudRunCommandTool.request.body?.({ ...FIELDS, deviceIds } as never)
      ).toThrow(/device ID/i)
    }
  )

  it.each(['macOS', 'ios', '', undefined])(
    'sends nothing to a device reporting OS family %j',
    async (osFamily) => {
      const fetch = vi.fn().mockImplementation(async () => jsonResponse({ osFamily }))
      vi.stubGlobal('fetch', fetch)

      await expect(runJumpCloudDeviceAction('erase')(FIELDS)).rejects.toThrow(
        /Windows, Linux, and Mac/
      )
      expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toEqual([])
    }
  )

  it.each([
    ['without a PIN', {}, { osFamily: 'darwin', mdm: MAC_MDM }, /six-digit PIN/],
    ['with a malformed PIN', { pin: '12345' }, { osFamily: 'darwin', mdm: MAC_MDM }, /six digits/],
    [
      'not enrolled in JumpCloud MDM',
      { pin: '123456' },
      { osFamily: 'darwin', mdm: { vendor: 'external' } },
      /not enrolled in JumpCloud MDM/,
    ],
  ])('never erases a Mac %s', async (_case, extra, device, message) => {
    const fetch = vi.fn().mockImplementation(async () => jsonResponse(device))
    vi.stubGlobal('fetch', fetch)

    await expect(runJumpCloudDeviceAction('erase')({ ...FIELDS, ...extra })).rejects.toThrow(
      message
    )
    expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toEqual([])
  })

  it('erases a Mac once through Apple MDM with its PIN', async () => {
    const fetch = vi
      .fn()
      .mockImplementation(async (url: string) =>
        url.endsWith('/v2/applemdms')
          ? jsonResponse([{ id: 'mdm1' }])
          : jsonResponse({ osFamily: 'darwin', mdm: MAC_MDM })
      )
    vi.stubGlobal('fetch', fetch)

    await runJumpCloudDeviceAction('erase')({ ...FIELDS, pin: '123456' })
    const posts = fetch.mock.calls.filter(([, init]) => init?.method === 'POST')
    expect(posts.map(([url, init]) => [url, init.body])).toEqual([
      [
        'https://console.jumpcloud.com/api/v2/applemdms/mdm1/devices/mdmDevice1/erase',
        '{"pin":"123456"}',
      ],
    ])
  })

  it('reports an accepted action as sent even when its response body breaks', async () => {
    const broken = new ReadableStream({
      start: (controller) => controller.error(new Error('connection reset')),
    })
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ osFamily: 'linux' }))
      .mockResolvedValueOnce(new Response(broken, { status: 201 }))
    vi.stubGlobal('fetch', fetch)

    await expect(runJumpCloudDeviceAction('erase')(FIELDS)).resolves.toMatchObject({
      success: true,
    })
  })

  it('sends the command once to a supported device', async () => {
    const fetch = vi.fn().mockImplementation(async () => jsonResponse({ osFamily: 'Windows' }))
    vi.stubGlobal('fetch', fetch)

    await runJumpCloudDeviceAction('erase')(FIELDS)
    const posts = fetch.mock.calls.filter(([, init]) => init?.method === 'POST')
    expect(posts.map(([url]) => url)).toEqual([
      'https://console.jumpcloud.com/api/systems/device1/command/builtin/erase',
    ])
  })
})
