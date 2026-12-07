import { describe, expect, it } from 'vitest'
import { admitWithinSizeBudget } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/file-upload/size-budget'

const MB = 1024 * 1024
const file = (name: string, megabytes: number) => ({ name, size: megabytes * MB })
const names = (files: { name: string }[]) => files.map(({ name }) => name)

describe('admitWithinSizeBudget', () => {
  it('stops admitting once files that each fit the per-file cap pass the total cap', () => {
    const candidates = Array.from({ length: 16 }, (_, i) => file(`ref-${i}.png`, 6))
    const { admitted, rejection } = admitWithinSizeBudget([], candidates, {
      maxFileBytes: 14 * MB,
      maxTotalBytes: 14 * MB,
    })
    expect(names(admitted)).toEqual(['ref-0.png', 'ref-1.png'])
    expect(rejection).toContain('14MB total limit')
  })

  it('counts files already on the field toward the total', () => {
    const { admitted, rejection } = admitWithinSizeBudget(
      [file('attached.png', 10)],
      [file('new.png', 5)],
      { maxFileBytes: 14 * MB, maxTotalBytes: 14 * MB }
    )
    expect(admitted).toEqual([])
    expect(rejection).toContain('new.png')
  })

  it('keeps a raised per-file cap (a model attachment limit) within the total cap', () => {
    const { admitted, rejection } = admitWithinSizeBudget([], [file('big.png', 30)], {
      maxFileBytes: 50 * MB,
      maxTotalBytes: 14 * MB,
    })
    expect(admitted).toEqual([])
    expect(rejection).toBe('big.png exceeds the maximum file size of 14MB')
  })

  it('skips a file that no longer fits but still admits a later, smaller one', () => {
    const { admitted } = admitWithinSizeBudget(
      [],
      [file('first.png', 12), file('too-big.png', 3), file('fits.png', 1)],
      {
        maxFileBytes: 14 * MB,
        maxTotalBytes: 14 * MB,
      }
    )
    expect(names(admitted)).toEqual(['first.png', 'fits.png'])
  })

  it('applies only the per-file cap when the field has no total cap', () => {
    const { admitted, rejection } = admitWithinSizeBudget(
      [file('attached.png', 9)],
      [file('a.png', 9), file('b.png', 11)],
      { maxFileBytes: 10 * MB }
    )
    expect(names(admitted)).toEqual(['a.png'])
    expect(rejection).toBe('b.png exceeds the maximum file size of 10MB')
  })
})
