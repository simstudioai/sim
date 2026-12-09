import { describe, expect, it } from 'vitest'
import { getPipedriveAuthHeaders } from '@/tools/pipedrive/utils'

describe('getPipedriveAuthHeaders', () => {
  it('returns x-api-token headers for API-token service accounts', () => {
    expect(getPipedriveAuthHeaders({ accessToken: 'api-token', authStyle: 'x-api-token' })).toEqual(
      {
        'x-api-token': 'api-token',
        Accept: 'application/json',
      }
    )
  })
})
