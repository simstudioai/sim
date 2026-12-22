import {
  inputValidationMock,
  inputValidationMockFns,
} from '@sim/testing/mocks/input-validation.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)

import { executeZoomInfoOperation } from '@/lib/internal/zoominfo/operations'

const { mockSecureFetchWithValidation } = inputValidationMockFns

function run(toolId: string, input: Record<string, unknown>) {
  return executeZoomInfoOperation(toolId, { ...input, accessToken: 'token' }, 'request-1')
}

function sentAttributes(): Record<string, unknown> {
  return JSON.parse(mockSecureFetchWithValidation.mock.calls[0][1].body).data.attributes
}

describe('ZoomInfo operations', () => {
  beforeEach(() => {
    mockSecureFetchWithValidation.mockReset()
    mockSecureFetchWithValidation.mockResolvedValue(Response.json({ data: [] }))
  })

  it('lets a dedicated filter win over the same key in additional filters', async () => {
    await run('zoominfo_search_companies', {
      country: 'Canada',
      additionalFilters: '{"country":"France","continent":"Europe"}',
    })
    expect(sentAttributes()).toEqual({ country: 'Canada', continent: 'Europe' })
  })

  it('omits untouched fields instead of sending null or blank filters', async () => {
    await run('zoominfo_search_contacts', {
      jobTitle: 'CTO',
      country: '',
      revenueMin: '',
      excludePartialProfiles: null,
      requiredFields: ' ',
      additionalFilters: '',
    })
    expect(sentAttributes()).toEqual({ jobTitle: 'CTO' })
  })

  it('ignores a sort left over from another operation on the news endpoints', async () => {
    await run('zoominfo_search_news', { url: 'https://example.com', sortBy: 'revenue', page: 2 })
    expect(new URL(mockSecureFetchWithValidation.mock.calls[0][0]).search).toBe(
      '?page%5Bnumber%5D=2'
    )
  })

  it('passes several company IDs through to scoop enrichment as ZoomInfo documents', async () => {
    await run('zoominfo_enrich_scoops', { companyId: '344589814, 346572700' })
    expect(sentAttributes()).toEqual({ companyId: '344589814, 346572700' })
  })

  it('reads loosely written switches and sort orders', async () => {
    await run('zoominfo_search_contacts', {
      excludePartialProfiles: 'True',
      sortBy: 'lastName',
      sortOrder: 'DESC',
    })
    expect(sentAttributes()).toEqual({ excludePartialProfiles: true })
    expect(mockSecureFetchWithValidation.mock.calls[0][0]).toContain('sort=-lastName')
  })

  it.each([
    [
      'additional filters that are not an object',
      'search_companies',
      { additionalFilters: '["x"]' },
      /additionalFilters/,
    ],
    [
      'a company ID that would change the path',
      'get_account_summary',
      { companyId: '1/../../users' },
      /companyId/,
    ],
    [
      'an ID too large to send exactly',
      'enrich_news',
      { companyId: '9007199254740993' },
      /companyId/,
    ],
    [
      'a lookup list ZoomInfo does not have',
      'lookup_data',
      { lookupField: '../users/usage' },
      /lookupField/,
    ],
    [
      'a company enrichment without a company',
      'enrich_scoops',
      { scoopTopic: '1' },
      /companyId, companyName, or companyWebsite/,
    ],
    [
      'more companies than one insights call takes',
      'get_company_insights',
      { companyIds: Array.from({ length: 51 }, (_, i) => i + 1) },
      /50/,
    ],
    ['an unparseable filter number', 'search_companies', { revenueMin: '10k' }, /revenueMin/],
    [
      'an object where text is expected',
      'search_companies',
      { companyName: { a: 1 } },
      /companyName/,
    ],
  ])('refuses %s before calling ZoomInfo', async (_case, operation, input, message) => {
    await expect(run(`zoominfo_${operation}`, input)).rejects.toMatchObject({
      message: expect.stringMatching(message),
      status: 400,
    })
    expect(mockSecureFetchWithValidation).not.toHaveBeenCalled()
  })
})
