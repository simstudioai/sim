import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import { describe, expect, it } from 'vitest'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'
import { scrapeTool } from '@/tools/firecrawl/scrape'
import { prepareToolRequest } from '@/tools/request-transport'

const mockLogger = getMockLogger('ResolvedSecretProjectionRefusal')

function refusals() {
  return mockLogger.error.mock.calls
    .filter(([message]) => message === 'Resolved secret projection refused')
    .map(([, fields]) => fields)
}

function registryWith(name: string, plaintext: string) {
  return new ResolvedSecretTraceRegistry([{ name, plaintext, encryptedValue: `encrypted-${name}` }])
}

describe('firecrawl_scrape model-input projection', () => {
  it('sends an ordinary scrape whose output formats hold no secret', () => {
    const registry = registryWith('UNUSED', 'unused-secret')

    expect(() =>
      prepareToolRequest(
        scrapeTool,
        {
          url: 'https://example.com',
          apiKey: 'firecrawl-key',
          formats: ['markdown', { type: 'json', prompt: 'List the job titles' }],
        },
        registry
      )
    ).not.toThrow()
    expect(refusals()).toEqual([])
  })

  it('sends a scrape whose URL carries a secret, since the URL is never model input', () => {
    const secret = 'url-token-secret'
    const url = `https://example.com/?token=${secret}`
    const registry = registryWith('URL_TOKEN', secret)
    registry.recordResolvedAtInputPath('URL_TOKEN', secret, ['url'])

    expect(() =>
      prepareToolRequest(
        scrapeTool,
        { url, apiKey: 'firecrawl-key', formats: ['markdown'] },
        registry
      )
    ).not.toThrow()
    expect(refusals()).toEqual([])
  })

  it('sends a secret inside a json-format prompt only as its placeholder', () => {
    const secret = 'prompt-token-secret'
    const prompt = `Use token ${secret} to extract`
    const registry = registryWith('TOKEN', secret)
    registry.recordResolvedAtInputPath('TOKEN', secret, ['formats', '1', 'prompt'])
    registry.recordResolvedInputProjection(
      ['formats', '1', 'prompt'],
      prompt,
      'Use token {{TOKEN}} to extract'
    )

    const request = prepareToolRequest(
      scrapeTool,
      {
        url: 'https://example.com',
        apiKey: 'firecrawl-key',
        formats: ['markdown', { type: 'json', prompt }],
      },
      registry
    )

    expect(request.body).toContain('Use token {{TOKEN}} to extract')
    expect(request.body).not.toContain(secret)
    expect(refusals()).toEqual([])
  })

  it.each([
    ['formats', { formats: 'markdown' }],
    ['scrapeOptions.formats', { scrapeOptions: { formats: 'markdown' } }],
  ])(
    'refuses a non-array %s and labels it a select failure, with no secret involved',
    (_, malformed) => {
      expect(() =>
        prepareToolRequest(
          scrapeTool,
          { url: 'https://example.com', apiKey: 'firecrawl-key', ...malformed },
          new ResolvedSecretTraceRegistry([])
        )
      ).toThrow('Model input could not be safely projected')
      expect(refusals()).toEqual([
        expect.objectContaining({ check: 'select', toolId: 'firecrawl_scrape' }),
      ])
    }
  )
})
