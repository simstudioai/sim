import { describe, expect, it } from 'vitest'
import { modalCallFunctionTool } from '@/tools/modal/call_function'
import type { ModalCallFunctionParams } from '@/tools/modal/types'

const transform = modalCallFunctionTool.transformResponse!
const buildHeaders = modalCallFunctionTool.request.headers as (
  params: ModalCallFunctionParams
) => Record<string, string>
const buildBody = modalCallFunctionTool.request.body as (params: ModalCallFunctionParams) => unknown
const resolveMethod = modalCallFunctionTool.request.method as (
  params: ModalCallFunctionParams
) => string

describe('modalCallFunctionTool request', () => {
  it('normalizes a lowercase method so the bodyless check still matches', () => {
    const params = { url: 'https://acme--app-fn.modal.run', method: 'get', body: { a: 1 } }
    expect(resolveMethod(params)).toBe('GET')
    expect(buildBody(params)).toBeUndefined()
  })

  it('drops a stale body on GET, so switching the method after typing one is safe', () => {
    const params = { url: 'https://acme--app-fn.modal.run', method: 'GET', body: '{"a":1}' }
    expect(buildBody(params)).toBeUndefined()
    expect(buildHeaders(params)).not.toHaveProperty('Content-Type')
  })

  it('passes a JSON string through untouched so the transport does not double-encode it', () => {
    const params = { url: 'https://acme--app-fn.modal.run', body: '{"a":1}' }
    expect(buildBody(params)).toBe('{"a":1}')
    expect(buildHeaders(params)['Content-Type']).toBe('application/json')
  })
})

describe('modalCallFunctionTool transformResponse', () => {
  it('surfaces a mislabelled JSON body as raw text instead of failing the call', async () => {
    const response = new Response('not json at all', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
    await expect(transform(response)).resolves.toMatchObject({
      success: true,
      output: { data: 'not json at all', status: 200 },
    })
  })

  it('refuses a response body past the size cap instead of buffering it', async () => {
    const response = new Response('x'.repeat(64), {
      status: 200,
      headers: { 'content-type': 'text/plain', 'content-length': String(64 * 1024 * 1024) },
    })
    await expect(transform(response)).rejects.toThrow(/exceeds maximum size/)
  })
})
