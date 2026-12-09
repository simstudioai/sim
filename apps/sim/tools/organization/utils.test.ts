import { describe, expect, it } from 'vitest'
import { documentIdList } from '@/tools/organization/utils'

describe('documentIdList', () => {
  it('keeps a link holding a comma whole, separating IDs only by line', () => {
    const link = 'https://example.atlassian.net/issues/?jql=project%20in%20(A,B)'
    expect(documentIdList(`${link}\n  doc-2  \n\n`)).toEqual([link, 'doc-2'])
  })

  it('passes a list through unsplit', () => {
    expect(documentIdList(['a,b'])).toEqual(['a,b'])
  })

  it('reads blank text as no IDs', () => {
    expect(documentIdList('  \n ')).toBeUndefined()
  })
})
