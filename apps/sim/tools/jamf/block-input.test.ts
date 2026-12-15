import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createBlockFromParams } from '@/lib/workflows/editing/builders'
import { getBlock } from '@/blocks'
import { JamfBlock } from '@/blocks/blocks/jamf'
import * as blockRegistry from '@/blocks/registry'
import { prepareToolExecution, transformBlockTool } from '@/providers/utils'
import { extractBlockParams } from '@/serializer/index'
import { prepareBlockState } from '@/stores/workflows/prepare-block-state'
import * as jamfTools from '@/tools/jamf'
import type { ToolConfig } from '@/tools/types'

const TOOLS: ToolConfig[] = Object.values(jamfTools)
const CREDENTIAL = { accessToken: 'token', instanceUrl: 'https://acme.jamfcloud.com' }
const MANAGEMENT_ID = '9932fad3-29e9-4b71-bc7c-77dcefce819d'

function toolFor(id: string): ToolConfig {
  const tool = TOOLS.find((candidate) => candidate.id === id)
  if (!tool) throw new Error(`No Jamf tool ${id}`)
  return tool
}

/** What a dropdown writes the first time it is shown: its own default, else its first option. */
function seededChoices(): Record<string, string> {
  return Object.fromEntries(
    JamfBlock.subBlocks.flatMap((field) => {
      if (field.type !== 'dropdown' || field.id === 'operation' || field.mode === 'trigger') {
        return []
      }
      const first = Array.isArray(field.options) ? field.options[0] : undefined
      const firstId = typeof first === 'object' ? first.id : first
      return [[field.id, String(field.value?.({}) ?? firstId ?? '')]]
    })
  )
}

type BlockPath = 'editor' | 'API'

/** The params a block hands its tool once only `written` was filled in. */
function blockParams(
  path: BlockPath,
  operation: string,
  written: Record<string, unknown>
): Record<string, unknown> {
  const inputs = { operation, ...written }
  let block
  if (path === 'API') {
    block = createBlockFromParams('jamf', { type: 'jamf', name: 'Jamf', inputs })
  } else {
    block = prepareBlockState({
      id: 'jamf',
      type: 'jamf',
      name: 'Jamf',
      position: { x: 0, y: 0 },
    })
    for (const [id, value] of Object.entries({ ...seededChoices(), ...inputs })) {
      block.subBlocks[id].value = value as string
    }
  }
  const params = extractBlockParams(block)
  return { ...params, ...JamfBlock.tools.config?.params?.(params), ...CREDENTIAL }
}

/** The request body a block sends once only `written` was filled in. */
function blockBody(path: BlockPath, operation: string, written: Record<string, unknown>): unknown {
  return toolFor(operation).request.body?.(blockParams(path, operation, written))
}

/** The params a Jamf tool gets from an agent that passed `args`, after its row was opened once. */
async function agentTool(operation: string, stored: Record<string, unknown> = {}) {
  const tool = toolFor(operation)
  const provider = await transformBlockTool(
    { type: 'jamf', params: { ...seededChoices(), ...stored } },
    { selectedOperation: operation, getAllBlocks: () => [JamfBlock], getTool: () => tool }
  )
  if (!provider) throw new Error(`${operation} was not offered to the agent`)
  return {
    offered: Object.keys(provider.parameters?.properties ?? {}),
    call: (args: Record<string, unknown>) => ({
      ...prepareToolExecution(provider, args, {}, undefined).executionParams,
      ...CREDENTIAL,
    }),
  }
}

beforeEach(() => {
  vi.mocked(getBlock).mockReturnValue(JamfBlock)
  vi.spyOn(blockRegistry, 'getBlock').mockReturnValue(JamfBlock)
})

describe.each(['editor', 'API'] as const)('Jamf writes from the %s', (path) => {
  it('sends only the field that was filled in', () => {
    expect(blockBody(path, 'jamf_update_computer', { computerId: '7', room: '2B' })).toEqual({
      userAndLocation: { room: '2B' },
    })
    expect(
      blockBody(path, 'jamf_update_mobile_device', { mobileDeviceId: '7', room: '2B' })
    ).toEqual({ location: { room: '2B' } })
    expect(blockBody(path, 'jamf_erase_mobile_device', { mobileDeviceId: '7' })).toEqual({})
    expect(blockBody(path, 'jamf_restart_device', { managementId: MANAGEMENT_ID })).toEqual({
      clientData: [{ managementId: MANAGEMENT_ID }],
      commandData: { commandType: 'RESTART_DEVICE' },
    })
  })

  it.each([
    ['jamf_update_computer_group_members', { groupId: '1', deviceIds: '7' }, 'add or remove'],
    ['jamf_lock_device', { managementId: MANAGEMENT_ID, unlockPassword: '123456' }, 'Device kind'],
    ['jamf_create_software_update_plan', { deviceId: '7' }, 'Update action'],
  ])('refuses %s until its choice is made', (operation, written, message) => {
    expect(() => blockBody(path, operation, written)).toThrow(message)
  })
})

describe('Jamf MDM command filter', () => {
  const operation = 'jamf_list_mdm_commands'
  const filter = 'status==Pending'
  const url = (params: Record<string, unknown>) => {
    const { request } = toolFor(operation)
    return typeof request.url === 'function' ? request.url(params) : request.url
  }

  it.each(['editor', 'API'] as const)('sends the filter written in the %s', (path) => {
    expect(
      new URL(url(blockParams(path, operation, { commandFilter: filter }))).searchParams.get(
        'filter'
      )
    ).toBe(filter)
  })

  it('keeps a filter pinned on the tool row over the model', async () => {
    const { call } = await agentTool(operation, { commandFilter: filter })
    expect(call({ filter: 'status==Error' })).toMatchObject({ filter })
  })
})

describe('Jamf number fields', () => {
  it('reads a deferral limit of only spaces as missing, not as zero', () => {
    expect(() =>
      blockBody('editor', 'jamf_create_software_update_plan', {
        deviceId: '7',
        objectType: 'COMPUTER',
        updateAction: 'DOWNLOAD_INSTALL_ALLOW_DEFERRAL',
        versionType: 'LATEST_MINOR',
        maxDeferrals: '  ',
      })
    ).toThrow('how many times the update can be deferred')
  })
})

describe('Jamf writes from an agent', () => {
  it.each(TOOLS.map((tool) => [tool.id, tool] as const))(
    'offers the model every input of %s and keeps what it passes',
    async (id, tool) => {
      const args = Object.fromEntries(
        Object.entries(tool.params)
          .filter(([, param]) => param.visibility === 'user-or-llm')
          .map(([name, param]) => [
            name,
            param.type === 'number' ? 7 : param.type === 'boolean' ? true : `model-${name}`,
          ])
      )
      const agent = await agentTool(id)
      expect(agent.offered).toEqual(expect.arrayContaining(Object.keys(args)))
      expect(agent.call(args)).toMatchObject(args)
    }
  )

  it('removes devices when the model asks to remove them', async () => {
    const operation = 'jamf_update_computer_group_members'
    const { call } = await agentTool(operation)
    const params = call({ groupId: '1', deviceIds: '7', membershipAction: 'remove' })
    expect(toolFor(operation).request.body?.(params)).toContain('<computer_deletions>')
  })

  it('keeps the allowed groups a person set, whatever group list the model sends', async () => {
    const operation = 'jamf_update_computer_group_members'
    expect((await agentTool(operation)).offered).not.toContain('allowedGroupIds')
    const { call } = await agentTool(operation, { allowedGroupIds: '15' })
    const params = call({
      groupId: '12',
      deviceIds: '7',
      membershipAction: 'add',
      allowedGroupIds: '12',
    })
    const { request } = toolFor(operation)
    expect(() => (typeof request.url === 'function' ? request.url(params) : request.url)).toThrow(
      'not in Allowed Group IDs'
    )
  })

  it.each([
    ['jamf_list_scripts', 'includeContents'],
    ['jamf_get_policy', 'includeScriptParameters'],
  ])('never lets the model turn on %s %s', async (operation, field) => {
    const { offered, call } = await agentTool(operation)
    expect(offered).not.toContain(field)
    expect(call({ [field]: true })).not.toHaveProperty(field, true)
  })

  it('changes only the field the model passed', async () => {
    const operation = 'jamf_update_mobile_device'
    const { call } = await agentTool(operation)
    expect(toolFor(operation).request.body?.(call({ mobileDeviceId: '7', room: '2B' }))).toEqual({
      location: { room: '2B' },
    })
  })

  it('refuses, rather than drops, a version or deferral that its choices rule out', async () => {
    const operation = 'jamf_create_software_update_plan'
    const { call } = await agentTool(operation)
    const plan = {
      deviceId: '7',
      objectType: 'COMPUTER',
      updateAction: 'DOWNLOAD_INSTALL',
      versionType: 'LATEST_MINOR',
    }
    const body = (extra: object) => toolFor(operation).request.body?.(call({ ...plan, ...extra }))
    expect(() => body({})).not.toThrow()
    expect(() => body({ specificVersion: '15.2' })).toThrow('OS version')
    expect(() => body({ maxDeferrals: 3 })).toThrow('deferral')
  })
})
