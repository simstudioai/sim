import { describe, expect, it } from 'vitest'
import { SequenzyBlock } from '@/blocks/blocks/sequenzy'
import type { BlockToolParamsContext } from '@/blocks/types'

function mapParams(params: Record<string, unknown>, context?: BlockToolParamsContext) {
  const mapper = SequenzyBlock.tools.config?.params
  if (!mapper) throw new Error('Sequenzy block has no params mapper')
  return mapper(params, context)
}

describe('Sequenzy block params mapper', () => {
  it.each([true, false])('preserves boolean enrollInSequences=%s on model tool calls', (value) => {
    expect(
      mapParams(
        { email: 'ada@example.com', enrollInSequences: value },
        { operation: 'sequenzy_create_subscriber' }
      ).enrollInSequences
    ).toBe(value)
  })

  it.each([
    ['true', true],
    ['false', false],
    ['', undefined],
  ])('maps canvas dropdown enrollInSequences %j to %j', (value, expected) => {
    expect(
      mapParams({
        operation: 'sequenzy_create_subscriber',
        email: 'ada@example.com',
        enrollInSequences: value,
      }).enrollInSequences
    ).toBe(expected)
  })

  it('drops empty optional strings and scopes mapped params to the selected operation', () => {
    const mapped = mapParams({
      operation: 'sequenzy_add_tag',
      oauthCredential: 'cred_1',
      email: 'ada@example.com',
      tag: 'vip',
      subject: 'stale send email field',
      duplicateStrategy: '',
    })

    expect(mapped).toEqual({
      oauthCredential: 'cred_1',
      email: 'ada@example.com',
      tag: 'vip',
    })
  })

  it('resolves every operation dropdown option directly to a registered tool in tools.access', () => {
    const toolSelector = SequenzyBlock.tools.config?.tool
    if (!toolSelector) throw new Error('Sequenzy block has no tool selector')
    const opSubBlock = SequenzyBlock.subBlocks.find((sb) => sb.id === 'operation')
    const options = Array.isArray(opSubBlock?.options) ? opSubBlock.options : []

    expect(options.length).toBe(SequenzyBlock.tools.access.length)
    for (const option of options) {
      expect(SequenzyBlock.tools.access).toContain(toolSelector({ operation: option.id }))
    }
  })
})
