import { describe, expect, it } from 'vitest'
import {
  linearAuthorizationHeader,
  linearNestedPageSize,
  readLinearField,
} from '@/tools/linear/utils'

describe('linearAuthorizationHeader', () => {
  it('returns a personal API key bare without the Bearer scheme', () => {
    expect(linearAuthorizationHeader('lin_api_abc123')).toBe('lin_api_abc123')
  })

  it('returns OAuth access tokens with the Bearer scheme', () => {
    expect(linearAuthorizationHeader('lin_oauth_xyz789')).toBe('Bearer lin_oauth_xyz789')
    expect(linearAuthorizationHeader('some-opaque-token')).toBe('Bearer some-opaque-token')
  })
})

describe('linearNestedPageSize', () => {
  it('keeps a 250-item page of nested connections under the 10,000-point query limit', () => {
    const perNode = 14 + linearNestedPageSize(250) * 1.3
    expect(250 * perNode).toBeLessThan(10_000)
  })
})

describe('readLinearField', () => {
  it('fails a mutation Linear answers with success: false', async () => {
    const response = Response.json({ data: { documentDelete: { success: false } } })
    await expect(readLinearField(response, 'documentDelete', 'Not deleted')).rejects.toThrow(
      'Not deleted'
    )
  })
})
