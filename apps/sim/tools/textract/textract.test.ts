import { describe, expect, it } from 'vitest'
import { textractParserTool } from '@/tools/textract/parser'

const respond = (body: unknown) => new Response(JSON.stringify(body))

describe('textract_parser', () => {
  const input = textractParserTool.operation.input

  it('throws when no document is provided for sync mode', () => {
    expect(() =>
      input({
        accessKeyId: 'key',
        secretAccessKey: 'secret',
        region: 'us-east-1',
      } as never)
    ).toThrow('Document is required for single-page processing')
  })

  it('surfaces the API error message on failure', async () => {
    await expect(
      textractParserTool.transformResponse!(respond({ success: false, error: 'Bad request' }))
    ).rejects.toThrow('Bad request')
  })
})
