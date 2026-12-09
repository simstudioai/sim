import { describe, expect, it } from 'vitest'
import { fileManageAppendBodySchema } from '@/lib/api/contracts/tools/file'

describe('fileAppendTool', () => {
  it('accepts one folder representation and rejects contradictory scopes', () => {
    expect(
      fileManageAppendBodySchema.safeParse({
        operation: 'append',
        fileName: 'notes.md',
        folderPaths: ['/Reports', '/Archive'],
        content: 'more',
      }).success
    ).toBe(true)
    expect(
      fileManageAppendBodySchema.safeParse({
        operation: 'append',
        fileName: 'notes.md',
        folderPath: '/Reports',
        folderPaths: ['/Archive'],
        content: 'more',
      }).success
    ).toBe(false)
  })
})
