import { describe, expect, it } from 'vitest'
import { DuoBlock } from '@/blocks/blocks/duo'
import * as duo from '@/tools/duo'
import { mergeToolParameters } from '@/tools/merge-params'
import { encodeToolParamValue } from '@/tools/param-shape'
import type { ExecutableToolConfig } from '@/tools/types'

const AUTH = {
  accessToken: 'secret',
  domain: 'api-xxxxxxxx.duosecurity.com',
  providerWorkspaceId: 'DIABCDEFGHIJKLMNOPQR',
}
const TOOLS = Object.values(duo) as ExecutableToolConfig[]

/** The one field a person typed, for operations that need more than their required params. */
const TYPED: Record<string, Record<string, unknown>> = {
  duo_send_push: { username: 'ana' },
  duo_verify_passcode: { username: 'ana' },
  duo_preauth: { username: 'ana' },
  duo_find_user: { username: 'ana' },
  duo_update_user: { notes: 'New' },
  duo_update_group: { description: 'New' },
  duo_update_phone: { extension: '7' },
  duo_get_authentication_logs: { mintime: '1700000000000', maxtime: '1700000060000' },
  duo_get_activity_logs: { mintime: '1700000000000', maxtime: '1700000060000' },
  duo_get_telephony_logs: { mintime: '1700000000000', maxtime: '1700000060000' },
}

/** What each surface stores in the block's fields before anyone touches them. */
const SURFACES: Record<string, () => Record<string, unknown>> = {
  /** A dropdown with no default of its own takes its first option. */
  editor: () =>
    Object.fromEntries(
      DuoBlock.subBlocks.map(({ id, type, options, value, defaultValue }) => [
        id,
        value?.({}) ??
          defaultValue ??
          (type === 'dropdown' && Array.isArray(options) ? options[0].id : null),
      ])
    ),
  'the API': () =>
    Object.fromEntries(
      DuoBlock.subBlocks.map(({ id, value }) => [
        id,
        value?.({ operation: 'duo_update_user' }) ?? null,
      ])
    ),
}

function filledIn(tool: ExecutableToolConfig): Record<string, unknown> {
  const required = Object.entries(tool.params)
    .filter(([name, param]) => param.required && !(name in AUTH))
    .map(([name, param]) => [name, param.type === 'boolean' ? false : 'X1'])
  return { ...AUTH, ...Object.fromEntries(required), ...TYPED[tool.id] }
}

/** Everything a call sends to Duo, apart from its dated signature. */
function sent(tool: ExecutableToolConfig, params: Record<string, unknown>): unknown {
  if (tool.operation) return tool.operation.input(params)
  const { url, body } = tool.request
  return [typeof url === 'function' ? url(params) : url, body?.(params)]
}

describe.each(Object.entries(SURFACES))('a Duo block from %s', (_name, untouched) => {
  it.each(TOOLS)('sends nothing the person did not fill in: $id', (tool) => {
    const filled = filledIn(tool)
    expect(sent(tool, { ...untouched(), ...filled })).toEqual(sent(tool, filled))
  })
})

describe('a Duo tool on an agent', () => {
  const row = Object.fromEntries(
    Object.entries(SURFACES.editor()).map(([id, value]) => [id, encodeToolParamValue(value)])
  )
  const args = TOOLS.flatMap((tool) =>
    Object.entries(tool.params)
      .filter(([name]) => !(name in AUTH))
      .map(([name, param]) => ({ id: tool.id, name, boolean: param.type === 'boolean' }))
  )

  it.each(args)('keeps the $name the model chose in $id', ({ name, boolean }) => {
    for (const chosen of boolean ? [true, false] : ['chosen']) {
      expect(mergeToolParameters(row, { [name]: chosen })[name]).toBe(chosen)
    }
  })
})

describe('a Duo field that one operation filters by and another requires', () => {
  const map = DuoBlock.tools.config?.params
  const cases = [
    { operation: 'duo_create_hardware_token', field: 'createTokenType', param: 'tokenType' },
    { operation: 'duo_list_hardware_tokens', field: 'listSerial', param: 'serial' },
    { operation: 'duo_get_identity_verification', field: 'checkInquiryId', param: 'inquiryId' },
  ]

  it.each(cases)('$operation reads $field on the canvas', ({ operation, field, param }) => {
    expect(map?.({ operation, [field]: 'typed', [param]: 'stale' })[param]).toBe('typed')
    expect(map?.({ operation, [param]: 'stale' })[param]).toBeUndefined()
  })

  it.each(cases)('$operation keeps the $param the model chose', ({ operation, param }) => {
    expect(map?.({ [param]: 'chosen' }, { operation })[param]).toBe('chosen')
  })
})
