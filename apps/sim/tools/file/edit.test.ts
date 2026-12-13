import { describe, expect, it } from 'vitest'
import { fileManageEditBodySchema } from '@/lib/api/contracts/tools/file'
import { fileEditTool } from '@/tools/file/edit'

describe('fileEditTool', () => {
  it('omits content from an anchored deletion', () => {
    const input = fileEditTool.operation.input({
      fileName: 'notes.md',
      mode: 'delete_between',
      startAnchor: '<!-- start -->',
      endAnchor: '<!-- end -->',
    })

    expect(input).not.toHaveProperty('content')
    expect(fileManageEditBodySchema.safeParse(input).success).toBe(true)
  })

  it('does not turn missing replacement content into a deletion', () => {
    const input = fileEditTool.operation.input({
      fileName: 'notes.md',
      mode: 'search_replace',
      search: 'keep me',
    })

    expect(input).toHaveProperty('content', undefined)
    expect(fileManageEditBodySchema.safeParse(input).success).toBe(false)
  })
})
