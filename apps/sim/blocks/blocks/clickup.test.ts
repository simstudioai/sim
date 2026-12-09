import { triggersMock } from '@sim/testing/mocks/triggers.mock'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/triggers', () => triggersMock)

import { ClickUpBlock } from '@/blocks/blocks/clickup'
import type { BlockToolParamsContext } from '@/blocks/types'

const mapParams = (
  inputs: Record<string, unknown>,
  context?: BlockToolParamsContext
): Record<string, unknown> => ClickUpBlock.tools.config?.params?.(inputs, context) ?? {}

/** On an agent call the stored operation reaches the mapper only on `context`, never in the args. */
describe('ClickUp agent tool calls', () => {
  it('keeps the model workspaceId when no workspace is picked', () => {
    expect(mapParams({ workspaceId: 'team-2' }, { operation: 'get_spaces' }).workspaceId).toBe(
      'team-2'
    )
  })
})
