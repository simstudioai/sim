import { describe, expect, it } from 'vitest'
import { getFunctionTool } from '@/tools/lambda/get_function'
import { listFunctionsTool } from '@/tools/lambda/list_functions'

const CONNECTION = {
  awsRegion: 'us-east-1',
  awsAccessKeyId: 'AKIA',
  awsSecretAccessKey: 'secret',
}

describe('Lambda tool operation input', () => {
  it('omits an optional param that arrived as an empty string or null', () => {
    const input = getFunctionTool.operation?.input?.({
      ...CONNECTION,
      functionName: 'alpha',
      qualifier: '',
    }) as Record<string, unknown>

    expect(input).not.toHaveProperty('qualifier')
  })

  it('keeps an explicit zero rather than treating it as absent', () => {
    const input = listFunctionsTool.operation?.input?.({
      ...CONNECTION,
      maxItems: 0,
    }) as Record<string, unknown>

    expect(input.maxItems).toBe(0)
  })
})
