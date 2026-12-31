import { describe, expect, it } from 'vitest'
import type { ContentUseDeclaration } from '../apps/sim/lib/content-use/declaration'
import type { ExecutableToolConfig } from '../apps/sim/tools/types'
import { findUndeclaredContentUse } from './check-content-use'

function tool(id: string, contentUse?: ContentUseDeclaration): ExecutableToolConfig {
  return {
    id,
    name: id,
    description: id,
    version: '1.0.0',
    effect: 'read',
    ...(contentUse ? { contentUse } : {}),
    params: {},
    operation: { input: (params) => params },
  }
}

const registry = (...tools: ExecutableToolConfig[]) =>
  Object.fromEntries(tools.map((entry) => [entry.id, entry]))

describe('findUndeclaredContentUse', () => {
  it('fails a knowledge or file tool that declares nothing', () => {
    expect(
      findUndeclaredContentUse(registry(tool('knowledge_read_everything'), tool('file_peek')))
    ).toEqual(['file_peek', 'knowledge_read_everything'])
  })

  it('passes a tool that declares either answer', () => {
    expect(
      findUndeclaredContentUse(
        registry(tool('knowledge_search', 'records'), tool('file_list', 'none'))
      )
    ).toEqual([])
  })

  it('leaves tools of other services alone', () => {
    expect(findUndeclaredContentUse(registry(tool('slack_message')))).toEqual([])
  })
})
