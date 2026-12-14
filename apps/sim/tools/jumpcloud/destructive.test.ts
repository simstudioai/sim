import { jsonResponse } from '@sim/testing/helpers/http'
import { describe, expect, it, vi } from 'vitest'
import { runJumpCloudDeviceAction } from '@/lib/internal/jumpcloud/operations/device-action'
import { JumpCloudBlock } from '@/blocks/blocks/jumpcloud'
import { prepareToolExecution, transformBlockTool } from '@/providers/utils'
import { humanConfirmationParams } from '@/tools/human-confirmation'
import {
  jumpcloudDeleteUserTool,
  jumpcloudEraseDeviceTool,
  jumpcloudLockDeviceTool,
  jumpcloudRestartDeviceTool,
  jumpcloudRunCommandTool,
} from '@/tools/jumpcloud'
import { type ExecutableToolConfig, isInternalToolConfig } from '@/tools/types'

vi.unmock('@/tools/metadata')

const DESTRUCTIVE: [ExecutableToolConfig, string][] = [
  [jumpcloudLockDeviceTool, 'confirmLock'],
  [jumpcloudRestartDeviceTool, 'confirmRestart'],
  [jumpcloudEraseDeviceTool, 'confirmErase'],
  [jumpcloudRunCommandTool, 'confirmRunCommand'],
  [jumpcloudDeleteUserTool, 'confirmDeleteUser'],
]
const CASES = DESTRUCTIVE.map(([tool, confirmation]) => ({ id: tool.id, tool, confirmation }))

const FIELDS = {
  accessToken: 'jca_key',
  userId: 'user1',
  deviceId: 'device1',
  commandId: 'command1',
  deviceIds: 'device1',
}

/** What the executor builds before it sends anything, after the block's real input merge. */
function prepare(tool: ExecutableToolConfig, stored: Record<string, unknown>): unknown {
  const inputs = { ...FIELDS, operation: tool.id, ...stored }
  const params = { ...inputs, ...JumpCloudBlock.tools.config?.params?.(inputs) }
  if (isInternalToolConfig(tool)) return tool.operation.input(params)
  const { url } = tool.request
  return typeof url === 'function' ? url(params) : url
}

describe('JumpCloud destructive operations', () => {
  it.each(CASES)('$id runs only on its own confirmation', ({ tool, confirmation }) => {
    const others = Object.fromEntries(DESTRUCTIVE.map(([, field]) => [field, true]))
    for (const unconfirmed of [undefined, null, '', false, 'false', 1]) {
      expect(() => prepare(tool, { ...others, [confirmation]: unconfirmed })).toThrow(
        'Turn on Confirm'
      )
    }
    expect(() => prepare(tool, { [confirmation]: true })).not.toThrow()
  })

  it.each(CASES)('$id takes no confirmation from a model', async ({ tool, confirmation }) => {
    // Copilot refuses to write or run whatever this names.
    expect(humanConfirmationParams(tool.id)).toEqual([confirmation])

    const provider = await transformBlockTool(
      { type: 'jumpcloud', params: {} },
      { selectedOperation: tool.id, getAllBlocks: () => [JumpCloudBlock], getTool: () => tool }
    )
    if (!provider) throw new Error(`${tool.id} was not offered to the agent`)
    expect(Object.keys(provider.parameters.properties)).not.toContain(confirmation)

    const { executionParams } = prepareToolExecution(
      provider,
      { ...FIELDS, [confirmation]: true },
      {},
      undefined
    )
    expect(() => prepare(tool, executionParams)).toThrow('Turn on Confirm')
  })

  it.each([undefined, '', ' , ', '[]', [], 'device1,*'])(
    'never sends a command for device list %j',
    (deviceIds) => {
      expect(() =>
        jumpcloudRunCommandTool.request.body?.({ ...FIELDS, deviceIds } as never)
      ).toThrow(/device ID/i)
    }
  )

  it.each(['darwin', 'macOS', '', undefined])(
    'sends nothing to a device reporting OS family %j',
    async (osFamily) => {
      const fetch = vi.fn().mockImplementation(async () => jsonResponse({ osFamily }))
      vi.stubGlobal('fetch', fetch)

      await expect(runJumpCloudDeviceAction('erase')(FIELDS)).rejects.toThrow(/Windows and Linux/)
      expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toEqual([])
    }
  )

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
