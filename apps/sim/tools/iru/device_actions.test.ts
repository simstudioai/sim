import { beforeEach, describe, expect, it, vi } from 'vitest'
import { executeIruTool } from '@/lib/internal/iru/execute-tool'
import { getBlock } from '@/blocks'
import { IruBlock } from '@/blocks/blocks/iru'
import { prepareToolExecution, transformBlockTool } from '@/providers/utils'
import { humanConfirmationParams } from '@/tools/human-confirmation'
import * as iruTools from '@/tools/iru'
import { type ExecutableToolConfig, isInternalToolConfig } from '@/tools/types'

vi.unmock('@/tools/metadata')

const TOOLS: ExecutableToolConfig[] = Object.values(iruTools)
const DEVICE = {
  accessToken: 'token',
  domain: 'acme.api.kandji.io',
  deviceId: 'f3d1c9a7-8b6b-4e64-9c2e-2af1c028b4e5',
}

const CONFIRMATIONS = {
  iru_lock_device: 'confirmLock',
  iru_restart_device: 'confirmRestart',
  iru_shutdown_device: 'confirmShutdown',
  iru_erase_device: 'confirmErase',
  iru_delete_device: 'confirmDelete',
  iru_clear_passcode: 'confirmClearPasscode',
  iru_enable_lost_mode: 'confirmEnableLostMode',
  iru_disable_lost_mode: 'confirmDisableLostMode',
}
const ACTIONS = Object.entries(CONFIRMATIONS)

function toolFor(id: string) {
  const tool = TOOLS.find((candidate) => candidate.id === id)
  if (!tool) throw new Error(`No Iru tool ${id}`)
  return tool
}

/** Builds what a tool would send: its URL, or the input of its in-process operation. */
function build(id: string, params: object): unknown {
  const tool = toolFor(id)
  const builder = isInternalToolConfig(tool) ? tool.operation.input : tool.request.url
  return (builder as (input: unknown) => unknown)({ ...DEVICE, ...params })
}

describe('Iru disruptive actions', () => {
  it.each(ACTIONS)('%s refuses to run until %s is turned on', (id, field) => {
    for (const unconfirmed of [undefined, false, 'false', 'true', 1]) {
      expect(() => build(id, { [field]: unconfirmed })).toThrow('Confirm that you want to')
    }
    expect(() => build(id, { [field]: true })).not.toThrow()
  })

  it.each(ACTIONS)('%s lets only a person set %s', async (id, field) => {
    vi.mocked(getBlock).mockReturnValue(IruBlock)
    const tool = toolFor(id)
    /** What the tool receives from an agent row a person set up as `stored`, called with `args`. */
    const agentCall = async (stored: object, args: object) => {
      const provider = await transformBlockTool(
        { type: 'iru', params: { ...stored } },
        { selectedOperation: id, getAllBlocks: () => [IruBlock], getTool: () => tool }
      )
      if (!provider) throw new Error(`${id} was not offered to the agent`)
      return prepareToolExecution(provider, { ...args }, {}, undefined).executionParams
    }
    const device = { deviceId: DEVICE.deviceId }
    const fromModel = await agentCall({}, { ...device, [field]: true })
    expect(() => build(id, fromModel)).toThrow('Confirm that you want to')
    const fromPerson = await agentCall({ [field]: 'true' }, device)
    expect(() => build(id, fromPerson)).not.toThrow()
    expect(humanConfirmationParams(id)).toEqual([field])
  })
})

describe('Iru Lock Device', () => {
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })

  /** Locks a device that Iru describes as `device`, answering the lock with a Mac's unlock PIN. */
  async function lock(device: object): Promise<string> {
    fetchMock.mockResolvedValueOnce(Response.json(device))
    fetchMock.mockResolvedValueOnce(Response.json({ PIN: '496406' }))
    const response = await executeIruTool({
      toolId: 'iru_lock_device',
      input: build('iru_lock_device', { confirmLock: true, message: 'Call IT' }),
    } as Parameters<typeof executeIruTool>[0])
    return response.text()
  }

  it('never returns the unlock PIN', async () => {
    const result = await lock({ platform: 'Mac', os_version: '15.2' })
    expect(JSON.parse(result)).toEqual({ success: true, output: { accepted: true } })
    expect(fetchMock.mock.calls[1]).toEqual([
      `https://acme.api.kandji.io/api/v1/devices/${DEVICE.deviceId}/action/lock`,
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ Message: 'Call IT' }) }),
    ])
  })

  it.each(['11', '11.4', ''])(
    'sends no lock to a Mac reporting macOS %j, which would deactivate an Apple silicon Mac',
    async (version) => {
      await expect(lock({ platform: 'Mac', os_version: version })).rejects.toThrow('macOS 11.5')
      expect(fetchMock).toHaveBeenCalledTimes(1)
    }
  )

  it.each([
    { platform: 'Mac', os_version: '11.5' },
    { platform: 'Mac', os_version: '10.15.7' },
    { platform: 'iPhone', os_version: '11.4' },
  ])('locks %j', async (device) => {
    await lock(device)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it.each([{}, 'maintenance'])(
    'sends no lock when Iru describes the device as %j',
    async (body) => {
      fetchMock.mockResolvedValueOnce(Response.json(body))
      await expect(lock({ platform: 'Mac', os_version: '15.2' })).rejects.toThrow('kind of device')
      expect(fetchMock).toHaveBeenCalledTimes(1)
    }
  )

  it('reports a lock that Iru rejects, with its status', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ platform: 'iPad' }))
    fetchMock.mockResolvedValueOnce(
      Response.json('This device is already locked.', { status: 400 })
    )
    await expect(lock({})).rejects.toMatchObject({
      message: 'This device is already locked.',
      status: 400,
    })
  })

  it('sends no lock when the device cannot be read first', async () => {
    fetchMock.mockResolvedValueOnce(Response.json('Not found', { status: 404 }))
    await expect(lock({ platform: 'Mac', os_version: '15.2' })).rejects.toThrow('Not found')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
