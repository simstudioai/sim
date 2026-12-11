import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockSend } = vi.hoisted(() => ({ mockSend: vi.fn() }))

vi.mock('@aws-sdk/client-bedrock-runtime', () => ({
  BedrockRuntimeClient: vi.fn().mockImplementation(
    class {
      send = mockSend
    }
  ),
  InvokeModelCommand: vi.fn().mockImplementation(
    class {
      constructor(readonly input: { body: string }) {}
    }
  ),
}))

import { createBedrockAdapter } from '@/lib/embeddings/providers/bedrock'
import { clearProviderClientCacheForTests } from '@/providers/client-cache'

function titanBody(vector: number[], tokens: number) {
  return new TextEncoder().encode(
    JSON.stringify({ embedding: vector, inputTextTokenCount: tokens })
  )
}

function send(inputs: string[]) {
  const adapter = createBedrockAdapter({
    modelName: 'amazon.titan-embed-text-v2:0',
    nativeDimensions: 1024,
    region: 'us-gov-west-1',
    accessKeys: { accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'secret' },
  })
  const request = adapter.buildRequest({ inputs, taskType: 'document', dimensions: 256 })
  if (!adapter.send) throw new Error('Bedrock adapter must sign its own requests')
  return { request, response: adapter.send(request, new AbortController().signal) }
}

describe('Bedrock Titan embedding adapter', () => {
  beforeEach(() => {
    mockSend.mockReset()
    clearProviderClientCacheForTests()
  })

  it('answers a batch with its vectors in input order and the summed token count', async () => {
    mockSend.mockImplementation(async (command: { input: { body: string } }) => {
      const { inputText, dimensions } = JSON.parse(command.input.body)
      expect(dimensions).toBe(256)
      return { body: titanBody([inputText.length], inputText.length) }
    })

    const { request, response } = send(['a', 'bb', 'ccc'])
    const json = await (await response).json()

    expect(request.parse(json)).toEqual([[1], [2], [3]])
    expect(request.parseTokens?.(json)).toBe(6)
  })

  /** A Bedrock refusal must reach the client as that HTTP status, and stop the batch's other calls. */
  it('turns the first AWS failure into its status and cancels the calls still in flight', async () => {
    const siblingSignals: AbortSignal[] = []
    mockSend.mockImplementation((command: { input: { body: string } }, options) => {
      const { inputText } = JSON.parse(command.input.body)
      if (inputText === 'denied') {
        return Promise.reject(
          Object.assign(new Error('no access to the model'), {
            name: 'AccessDeniedException',
            $metadata: { httpStatusCode: 403 },
          })
        )
      }
      siblingSignals.push(options.abortSignal)
      return new Promise((_, reject) => {
        options.abortSignal.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
        )
      })
    })

    const { response } = send(['slow-1', 'slow-2', 'slow-3', 'denied'])
    const result = await response

    expect(result.status).toBe(403)
    expect(siblingSignals.length).toBeGreaterThan(0)
    expect(siblingSignals.every((signal) => signal.aborted)).toBe(true)
  })

  it('leaves a token count it cannot total to the client estimate', async () => {
    mockSend.mockResolvedValueOnce({ body: titanBody([1], 3) }).mockResolvedValueOnce({
      body: new TextEncoder().encode(JSON.stringify({ embedding: [2] })),
    })

    const { request, response } = send(['a', 'b'])

    expect(request.parseTokens?.(await (await response).json())).toBeUndefined()
  })
})
