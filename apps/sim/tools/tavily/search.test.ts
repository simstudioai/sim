import { jsonResponse } from '@sim/testing'
import { expect, it } from 'vitest'
import { isPathInSchema } from '@/executor/utils/block-reference'
import { searchTool } from '@/tools/tavily/search'

it('makes the source date from a news result available to downstream blocks', async () => {
  if (!searchTool.transformResponse) throw new Error('Missing response transform')
  const article = { title: 'Bulletin', url: 'https://example.com/bulletin', content: 'Update' }
  const date = 'Tue, 11 Mar 2025 17:00:00 GMT'
  const result = await searchTool.transformResponse(
    jsonResponse({
      results: [
        { ...article, published_date: date },
        { ...article, published_date: null },
        article,
      ],
    })
  )

  expect(result.output.results).toStrictEqual([
    { ...article, published_date: date },
    article,
    article,
  ])
  expect(isPathInSchema(searchTool.outputs, ['results[0]', 'published_date'])).toBe(true)
})
