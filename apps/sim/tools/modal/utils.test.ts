import { describe, expect, it } from 'vitest'
import {
  appendModalQueryParams,
  modalOpenAiUrl,
  modalProxyAuthHeaders,
  modalWebFunctionUrl,
} from '@/tools/modal/utils'

describe('modalProxyAuthHeaders', () => {
  it('trims pasted whitespace off both halves of the pair', () => {
    expect(modalProxyAuthHeaders({ tokenId: ' wk-123 ', tokenSecret: '\tws-456\n' })).toEqual({
      'Modal-Key': 'wk-123',
      'Modal-Secret': 'ws-456',
    })
  })

  it('omits auth entirely when the pair is absent, for unauthenticated Web Functions', () => {
    expect(modalProxyAuthHeaders({})).toEqual({})
    expect(modalProxyAuthHeaders({ tokenId: 'wk-123' })).toEqual({})
    expect(modalProxyAuthHeaders({ tokenId: 'wk-123', tokenSecret: '   ' })).toEqual({})
  })

  it('fails loudly when a half is missing on an endpoint that always authenticates', () => {
    expect(() => modalProxyAuthHeaders({ tokenId: 'wk-123' }, { required: true })).toThrow(
      /token ID and token secret are required/
    )
  })
})

describe('modalOpenAiUrl', () => {
  it('does not double the /v1 when the pasted URL already carries it', () => {
    expect(modalOpenAiUrl('https://inference.us-west.modal.direct/v1', '/models')).toBe(
      'https://inference.us-west.modal.direct/v1/models'
    )
  })

  it('tolerates trailing slashes from a copied dashboard URL', () => {
    expect(modalOpenAiUrl('https://inference.us-west.modal.direct//', '/models')).toBe(
      'https://inference.us-west.modal.direct/v1/models'
    )
  })

  it('rejects a cleartext URL rather than leaking the proxy token', () => {
    expect(() => modalOpenAiUrl('http://my-endpoint.modal.direct', '/models')).toThrow(/https/)
  })
})

describe('modalWebFunctionUrl', () => {
  it('rejects a cleartext function URL', () => {
    expect(() => modalWebFunctionUrl('http://acme--app-fn.modal.run')).toThrow(/https/)
  })
})

describe('appendModalQueryParams', () => {
  it('encodes keys and values and joins onto an existing query string', () => {
    expect(appendModalQueryParams('https://acme--app-fn.modal.run?a=1', { 'b c': 'd&e' })).toBe(
      'https://acme--app-fn.modal.run?a=1&b%20c=d%26e'
    )
  })

  it('skips blank keys and null values so an empty table row adds nothing', () => {
    expect(
      appendModalQueryParams('https://acme--app-fn.modal.run', {
        '': 'orphan',
        keep: 'yes',
        drop: null,
      })
    ).toBe('https://acme--app-fn.modal.run?keep=yes')
  })
})
