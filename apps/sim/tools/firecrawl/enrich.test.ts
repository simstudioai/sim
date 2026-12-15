import { jsonResponse } from '@sim/testing/helpers/http'
import { describe, expect, it } from 'vitest'
import { firecrawlEnrichTool } from '@/tools/firecrawl/enrich'
import type { FirecrawlEnrichParams } from '@/tools/firecrawl/types'

async function transform(payload: unknown, params?: Partial<FirecrawlEnrichParams>) {
  if (!firecrawlEnrichTool.transformResponse) throw new Error('Missing response transform')
  return firecrawlEnrichTool.transformResponse(
    jsonResponse(payload),
    params as FirecrawlEnrichParams | undefined
  )
}

/** An `enrich/auto` envelope: the wrapper is free, provider charges sit in `credits_used`. */
function waterfall(person: Record<string, unknown>, billing: Record<string, unknown>) {
  return {
    success: true,
    data: {
      creditsCost: 0,
      alexandria: [
        {
          provider: 'firecrawl',
          capability: 'enrich/auto',
          creditsCost: 0,
          data: { people: [{ input_index: 0, ...person }], ...billing },
        },
      ],
    },
  }
}

describe('Alexandria enrichment wire contract', () => {
  it('surfaces provider errors inside a successful HTTP envelope', async () => {
    const result = await transform({
      success: true,
      data: {
        creditsCost: 0,
        alexandria: [
          {
            error: {
              code: 'THIRD_PARTY_DATA_TERMS_REQUIRED',
              message: 'Accept provider terms',
              status: 403,
            },
          },
        ],
      },
    })
    expect(result.success).toBe(false)
    expect(result.error).toContain('Accept provider terms')
    expect(result.output.statusCode).toBe(403)
  })

  it('preserves a provider 404 for the enrichment runner to classify as no match', async () => {
    const result = await transform({
      success: true,
      data: { creditsCost: 0, alexandria: [{ error: { message: 'No match', status: 404 } }] },
    })
    expect(result.success).toBe(false)
    expect(result.output.statusCode).toBe(404)
  })

  it('rejects malformed success envelopes instead of reporting a clean miss', async () => {
    await expect(
      transform({ success: true, data: { creditsCost: 0, alexandria: [] } })
    ).rejects.toThrow(/result/i)
  })

  it('bills Firecrawl credits rather than the upstream provider metadata', async () => {
    const result = await transform({
      success: true,
      data: {
        creditsCost: 10,
        alexandria: [
          {
            provider: 'people-data-labs',
            capability: 'person/enrich',
            data: { data: { linkedin_url: 'linkedin.com/in/jane' }, metadata: { credits: 0 } },
          },
        ],
      },
    })
    const pricing = firecrawlEnrichTool.hosting?.pricing
    if (pricing?.type !== 'custom') throw new Error('Missing usage pricing')
    expect(
      pricing.getCost({ apiKey: 'test', enrichmentType: 'linkedin' }, result.output)
    ).toMatchObject({ cost: 0.01 })
  })

  it.each([undefined, -1, '30', null])(
    'rejects unusable reported usage: %s',
    async (creditsCost) => {
      await expect(
        transform({
          success: true,
          data: {
            creditsCost,
            alexandria: [
              {
                provider: 'people-data-labs',
                capability: 'company/enrich',
                data: { website: 'acme.com' },
              },
            ],
          },
        })
      ).rejects.toThrow(/credits/i)
    }
  )

  it.each([
    [{ credits_used: 9 }, 9],
    [{ credits_used: 9, credits_pending: 30 }, 39],
  ])(
    'bills the waterfall from provider credits, including unconfirmed ones: %o',
    async (billing, credits) => {
      const result = await transform(waterfall({ fields: {}, results: [] }, billing))
      expect(result.output.creditsUsed).toBe(credits)
    }
  )

  it('rejects a waterfall response without provider credits instead of billing zero', async () => {
    await expect(transform(waterfall({ fields: {}, results: [] }, {}))).rejects.toThrow(/credits/i)
  })

  it.each([
    [
      { provider: 'anymailfinder', value: 'jane@acme.io', verified: true, domain_match: true },
      true,
    ],
    [
      { provider: 'anymailfinder', value: 'jane@acme.com', verified: true, domain_match: false },
      false,
    ],
    [{ provider: 'anymailfinder', value: 'jane@mail.acme.com', verified: true }, true],
    [{ provider: 'anymailfinder', value: 'jane@other.com', verified: false }, false],
  ])(
    'returns a work email only when %o matches the requested company',
    async (field, domainMatch) => {
      const result = await transform(
        waterfall({ fields: { work_email: field }, results: [] }, { credits_used: 9 }),
        { enrichmentType: 'work_email', companyDomain: 'https://www.acme.com/team' }
      )
      expect(result.output.emailDomainMatch).toBe(domainMatch)
      expect(result.output.email).toBe(domainMatch ? field.value : null)
    }
  )

  it.each([
    [
      'datalegion',
      {
        matches: [
          { person: { phones: [{ number: '+1 202 555 0100' }], mobile_phone: '+12025550123' } },
        ],
      },
    ],
    [
      'getleadsio',
      { results: [{ data: { company_phone: '+12025550100', mobile_phone: '+12025550123' } }] },
    ],
    [
      'fullenrich',
      {
        results: [
          {
            contact_info: {
              company_phone: '+12025550100',
              most_probable_phone: { number: '+12025550123' },
            },
          },
        ],
      },
    ],
  ])('reads the mobile number from a %s record, never its company line', async (provider, data) => {
    const result = await transform(
      waterfall(
        {
          fields: { mobile: { provider, complete: true } },
          results: [
            { provider: 'other', data: { mobile_phone: '+19995550000' } },
            { provider, data },
          ],
        },
        { credits_used: 50 }
      )
    )
    expect(result.output.phone).toBe('+12025550123')
  })

  it('keeps the email from a lookup that named no company domain', async () => {
    const result = await transform(
      waterfall(
        {
          fields: { work_email: { provider: 'findymail', value: 'jane@acme.com', verified: true } },
          results: [],
        },
        { credits_used: 1 }
      ),
      { enrichmentType: 'work_email', linkedinUrl: 'https://www.linkedin.com/in/jane' }
    )
    expect(result.output.email).toBe('jane@acme.com')
    expect(result.output.emailDomainMatch).toBeNull()
  })

  it('reads a mobile number from a typed phone list', async () => {
    const result = await transform(
      waterfall(
        {
          fields: { mobile: { provider: 'newprovider', complete: true } },
          results: [
            {
              provider: 'newprovider',
              data: {
                phones: [
                  { type: 'work', number: '+12025550100' },
                  { type: 'Mobile', number: 12025550123 },
                ],
              },
            },
          ],
        },
        { credits_used: 50 }
      )
    )
    expect(result.output.phone).toBe('12025550123')
  })
})
