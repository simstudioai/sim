import { createBlock } from '@sim/testing'
import { describe, expect, it } from 'vitest'
import { normalizeWorkflowState } from '@/stores/workflows/workflow/validation'

describe('normalizeWorkflowState', () => {
  it('moves containers that contain each other to the top level and keeps what they hold', () => {
    const { state, warnings } = normalizeWorkflowState({
      blocks: {
        a: createBlock({ id: 'a', type: 'loop', parentId: 'b' }),
        b: createBlock({ id: 'b', type: 'loop', parentId: 'a' }),
        child: createBlock({ id: 'child', parentId: 'a' }),
      },
      edges: [],
      loops: {},
      parallels: {},
    })

    const parents = Object.values(state.blocks).map(({ id, data }) => [id, data?.parentId])
    expect(parents).toEqual([
      ['a', undefined],
      ['b', undefined],
      ['child', 'a'],
    ])
    expect(state.loops.a.nodes).toEqual(['child'])
    expect(state.loops.b.nodes).toEqual([])
    expect(warnings).toHaveLength(2)
  })
})
