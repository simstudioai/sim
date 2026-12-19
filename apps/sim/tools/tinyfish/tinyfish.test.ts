import { jsonResponse } from '@sim/testing'
import { describe, expect, it } from 'vitest'
import { TinyFishBlock } from '@/blocks/blocks/tinyfish'
import { fetchUrlsTool } from '@/tools/tinyfish/fetch_urls'
import { getRunTool } from '@/tools/tinyfish/get_run'
import { TINYFISH_AGENT_STEP_USD } from '@/tools/tinyfish/hosting'
import { listProfilesTool } from '@/tools/tinyfish/list_profiles'
import { runTool } from '@/tools/tinyfish/run'
import { searchTool } from '@/tools/tinyfish/search'
import { buildAutomationBody, parseJsonSchema, parseList } from '@/tools/tinyfish/utils'

const API_KEY = 'test-key'

describe('buildAutomationBody', () => {
  it('nests agent mode and max steps under agent_config', () => {
    const body = buildAutomationBody({
      url: 'https://example.com',
      goal: 'Find pricing',
      agentMode: 'strict',
      maxSteps: 50,
    })
    expect(body.agent_config).toEqual({ mode: 'strict', max_steps: 50 })
  })

  it('drops a country code when the proxy is off, rather than sending a disabled proxy', () => {
    const body = buildAutomationBody({
      url: 'https://example.com',
      goal: 'Find pricing',
      proxyCountryCode: 'GB',
    })
    expect(body).not.toHaveProperty('proxy_config')
  })

  it('scopes vault credentials only when the vault is opted into', () => {
    const scoped = buildAutomationBody({
      url: 'https://example.com',
      goal: 'Log in',
      useVault: true,
      credentialItemIds: 'cred:a:Work:1, cred:b:Home:2',
    })
    expect(scoped.use_vault).toBe(true)
    expect(scoped.credential_item_ids).toEqual(['cred:a:Work:1', 'cred:b:Home:2'])

    const unscoped = buildAutomationBody({
      url: 'https://example.com',
      goal: 'Log in',
      credentialItemIds: 'cred:a:Work:1',
    })
    expect(unscoped).not.toHaveProperty('use_vault')
    expect(unscoped).not.toHaveProperty('credential_item_ids')
  })

  it('selects a browser context profile only when the profile is opted into', () => {
    const scoped = buildAutomationBody({
      url: 'https://example.com',
      goal: 'Read the dashboard',
      useProfile: true,
      profileId: 'prof_abc123',
    })
    expect(scoped.use_profile).toBe(true)
    expect(scoped.profile_id).toBe('prof_abc123')

    const unscoped = buildAutomationBody({
      url: 'https://example.com',
      goal: 'Read the dashboard',
      profileId: 'prof_abc123',
    })
    expect(unscoped).not.toHaveProperty('use_profile')
    expect(unscoped).not.toHaveProperty('profile_id')
  })

  it('treats a serialized off switch as off, not as a truthy string', () => {
    const body = buildAutomationBody({
      url: 'https://example.com',
      goal: 'Read the dashboard',
      useProfile: 'false',
      useVault: 'false',
      proxyEnabled: 'false',
      proxyCountryCode: 'GB',
    })
    expect(body).not.toHaveProperty('use_profile')
    expect(body).not.toHaveProperty('use_vault')
    expect(body).not.toHaveProperty('proxy_config')
  })

  it('honours a serialized on switch, which an imported workflow can carry', () => {
    const body = buildAutomationBody({
      url: 'https://example.com',
      goal: 'Read the dashboard',
      useProfile: 'true',
      useVault: 'true',
      proxyEnabled: 'true',
    })
    expect(body.use_profile).toBe(true)
    expect(body.use_vault).toBe(true)
    expect(body.proxy_config).toEqual({ enabled: true, type: 'tetra' })
  })
})

describe('parseJsonSchema', () => {
  it('rejects a schema that is not a JSON object', () => {
    expect(() => parseJsonSchema('[1, 2]')).toThrow('Output Schema must be a JSON object')
  })

  it('rejects an already-parsed array, which the executor can hand a json input', () => {
    expect(() => parseJsonSchema([1, 2] as unknown as Record<string, unknown>)).toThrow(
      'Output Schema must be a JSON object'
    )
  })
})

describe('parseList', () => {
  it('splits on commas and newlines and drops blank entries', () => {
    expect(parseList('https://a.com,\n https://b.com , ')).toEqual([
      'https://a.com',
      'https://b.com',
    ])
  })
})

describe('tinyfish_run', () => {
  it('reports a FAILED run as a failure even though the HTTP status is 200', async () => {
    const result = await runTool.transformResponse!(
      jsonResponse({
        run_id: 'run-2',
        status: 'FAILED',
        started_at: '2026-01-01T00:00:00Z',
        finished_at: '2026-01-01T00:02:00Z',
        num_of_steps: 42,
        result: null,
        schema_validation: null,
        error: {
          code: 'service_busy',
          message: 'Browser crashed',
          category: 'SYSTEM_FAILURE',
          retry_after: 60,
          help_url: 'https://docs.tinyfish.ai/prompting-guide',
        },
      })
    )

    expect(result.success).toBe(false)
    expect(result.error).toBe('Browser crashed')
    expect(result.output.result).toBeNull()
  })

  it('surfaces the API error code and message on a non-2xx response', async () => {
    await expect(
      runTool.transformResponse!(
        jsonResponse(
          { error: { code: 'INVALID_API_KEY', message: 'Invalid or expired API key' } },
          { status: 401 }
        )
      )
    ).rejects.toThrow('INVALID_API_KEY: Invalid or expired API key')
  })

  it('falls back to the status line when the error body is not parseable', async () => {
    await expect(
      runTool.transformResponse!(new Response('gateway down', { status: 502 }))
    ).rejects.toThrow('TinyFish request failed with status 502')
  })
})

describe('tinyfish model input', () => {
  it('projects the goal, which the agent model reads verbatim', () => {
    const select =
      runTool.request.modelInput?.mode === 'project' && runTool.request.modelInput.select
    expect(select).toBeTruthy()
    expect(
      (select as (p: never) => unknown)({
        goal: 'Find pricing',
        outputSchema: '{"type":"object"}',
      } as never)
    ).toEqual({ goal: 'Find pricing', outputSchema: '{"type":"object"}' })
  })

  it('leaves the target URL unprojected, since it is a resource locator', () => {
    const select =
      runTool.request.modelInput?.mode === 'project' && runTool.request.modelInput.select
    const selection = (select as (p: never) => Record<string, unknown>)({
      goal: 'Find pricing',
      url: 'https://example.com',
    } as never)
    expect(selection).not.toHaveProperty('url')
  })
})

describe('tinyfish hosted-key config', () => {
  it('bills the synchronous run on the steps the API reported', () => {
    const pricing = runTool.hosting?.pricing
    if (pricing?.type !== 'custom') throw new Error('expected custom pricing')

    expect(pricing.getCost({} as never, { numOfSteps: 5 })).toEqual({
      cost: 5 * TINYFISH_AGENT_STEP_USD,
      metadata: { steps: 5 },
    })
  })

  it('refuses to bill a run whose step count is missing or unusable', () => {
    const pricing = runTool.hosting?.pricing
    if (pricing?.type !== 'custom') throw new Error('expected custom pricing')

    expect(() => pricing.getCost({} as never, { numOfSteps: null })).toThrow('num_of_steps')
    expect(() => pricing.getCost({} as never, { numOfSteps: 'five' })).toThrow('non-numeric')
  })

  it('throttles Fetch on URLs, the axis TinyFish itself limits', () => {
    const rateLimit = fetchUrlsTool.hosting?.rateLimit
    if (rateLimit?.mode !== 'custom') throw new Error('expected custom rate limit')

    const urls = rateLimit.dimensions.find((dimension) => dimension.name === 'urls')
    expect(urls?.extractUsage({ urls: 'https://a.com, https://b.com' }, {})).toBe(2)
    expect(urls?.extractUsage({}, {})).toBe(0)
  })
})

describe('tinyfish_get_run', () => {
  it('percent-encodes the run id into the path', () => {
    const url = getRunTool.request.url as (params: { runId: string }) => string
    expect(url({ runId: ' a/b ' })).toBe('https://agent.tinyfish.ai/v1/runs/a%2Fb')
  })
})

describe('tinyfish_fetch', () => {
  it('keeps per-URL failures alongside the successful results', async () => {
    const result = await fetchUrlsTool.transformResponse!(
      jsonResponse({
        results: [
          {
            url: 'https://a.com',
            final_url: 'https://www.a.com',
            title: 'A',
            description: null,
            language: 'en',
            format: 'markdown',
            text: '# A',
            author: null,
            published_date: null,
            latency_ms: 120,
          },
        ],
        errors: [{ url: 'https://b.com', error: 'Failed to fetch resource' }],
      })
    )

    expect(result.success).toBe(true)
    expect(result.output.results[0]).toMatchObject({
      finalUrl: 'https://www.a.com',
      publishedDate: null,
      latencyMs: 120,
      links: [],
      imageLinks: [],
    })
    expect(result.output.errors).toEqual([
      { url: 'https://b.com', error: 'Failed to fetch resource' },
    ])
  })
})

describe('tinyfish request headers', () => {
  it('names Sim on Search and Fetch, which take no api_integration field', () => {
    const headers = searchTool.request.headers as (params: {
      apiKey: string
    }) => Record<string, string>
    expect(headers({ apiKey: API_KEY })).toMatchObject({
      'X-API-Key': API_KEY,
      'X-TF-Client-Name': 'sim',
    })

    const fetchHeaders = fetchUrlsTool.request.headers as typeof headers
    expect(fetchHeaders({ apiKey: API_KEY })['X-TF-Client-Name']).toBe('sim')
  })
})

describe('tinyfish_fetch bounds', () => {
  function body(urls: string) {
    return () => fetchUrlsTool.request.body!({ urls, apiKey: API_KEY } as never)
  }

  it('names the empty and over-long cases instead of letting the API 400', () => {
    expect(body('  , ,')).toThrow('At least one URL is required')
    expect(
      body(Array.from({ length: 11 }, (_, index) => `https://a${index}.com`).join(','))
    ).toThrow('at most 10 URLs')
  })

  it('accepts exactly the documented maximum', () => {
    expect(
      body(Array.from({ length: 10 }, (_, index) => `https://a${index}.com`).join(','))
    ).not.toThrow()
  })
})

describe('tinyfish profile diagnostics', () => {
  it('reports no hint rather than a half-filled one when a field is missing', async () => {
    const result = await runTool.transformResponse!(
      jsonResponse({
        run_id: 'run_1',
        status: 'FAILED',
        profile_hint: { message: 'Try a profile', reason: 'bot_challenge' },
      })
    )
    expect(result.output.profileHint).toBeNull()
  })
})

describe('tinyfish_list_profiles', () => {
  it('reads the list out of a bare array or a data envelope, neither of which the API documents', async () => {
    const bare = await listProfilesTool.transformResponse!(
      jsonResponse([{ id: 'prof_1', name: 'One' }])
    )
    expect(bare.output.profiles.map((profile) => profile.profileId)).toEqual(['prof_1'])

    const enveloped = await listProfilesTool.transformResponse!(
      jsonResponse({ data: [{ id: 'prof_2', name: 'Two' }] })
    )
    expect(enveloped.output.profiles.map((profile) => profile.profileId)).toEqual(['prof_2'])
  })

  it('reports an unknown default rather than guessing the profile is not the default', async () => {
    const result = await listProfilesTool.transformResponse!(
      jsonResponse({ profiles: [{ id: 'prof_1', name: 'One' }] })
    )
    expect(result.output.profiles[0].isDefault).toBeNull()
  })
})

describe('TinyFish block', () => {
  it('renames the list-runs goal filter onto the goal query the tool sends', () => {
    const params = TinyFishBlock.tools.config?.params?.({
      operation: 'tinyfish_list_runs',
      goalFilter: 'pricing',
    })
    expect(params).toMatchObject({ goal: 'pricing' })
  })

  it('keeps the goal filter the model supplied on an Agent tool call', () => {
    const args = { apiKey: API_KEY, goal: 'checkout' }
    const mapped = TinyFishBlock.tools.config?.params?.(args, { operation: 'tinyfish_list_runs' })
    expect({ ...args, ...mapped }).toMatchObject({ goal: 'checkout' })
  })

  it('leaves the automation goal alone on a run operation', () => {
    const params = TinyFishBlock.tools.config?.params?.({
      operation: 'tinyfish_run',
      goalFilter: 'pricing',
    })
    expect(params).not.toHaveProperty('goal')
  })

  it('rejects a numeric text input that does not parse instead of dropping the cap', () => {
    expect(() =>
      TinyFishBlock.tools.config?.params?.({
        operation: 'tinyfish_run',
        maxDurationSeconds: '5 minutes',
      })
    ).toThrow('Invalid numeric value for Max Duration (seconds): 5 minutes')

    expect(() =>
      TinyFishBlock.tools.config?.params?.({ operation: 'tinyfish_run', maxSteps: 'lots' })
    ).toThrow('Invalid numeric value for Max Steps: lots')
  })

  it('coerces the numeric text inputs and drops them when blank', () => {
    expect(
      TinyFishBlock.tools.config?.params?.({ operation: 'tinyfish_run', maxSteps: '50' })
    ).toMatchObject({ maxSteps: 50 })
    expect(
      TinyFishBlock.tools.config?.params?.({ operation: 'tinyfish_run', maxSteps: '  ' })
    ).not.toHaveProperty('maxSteps')
  })
})
