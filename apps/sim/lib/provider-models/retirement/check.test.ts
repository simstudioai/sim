import { jsonResponse } from '@sim/testing/helpers/http'
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  checkModelRetirements,
  RETIREMENT_PROVIDERS,
  UNCHECKED_HOSTED_PROVIDERS,
} from '@/lib/provider-models/retirement'
import { resolveFireworksWireModel } from '@/providers/fireworks/utils'
import {
  findProviderFromModel,
  getHostedModels,
  getModelSunsetStatus,
  getStaticProviderModels,
} from '@/providers/models'

const PLATFORM_KEYS = {
  OPENAI_API_KEY_1: 'sk-openai-platform-key',
  ANTHROPIC_API_KEY_1: 'sk-ant-platform-key',
  GEMINI_API_KEY_1: 'gemini-platform-key',
  ZAI_API_KEY_1: 'zai-platform-key',
  XAI_API_KEY_1: 'xai-platform-key',
  KIMI_API_KEY_1: 'kimi-platform-key',
  FIREWORKS_API_KEY_1: 'fireworks-platform-key',
}

const TODAY = new Date('2026-12-16T12:00:00Z')

/** The catalog models the check reads for a provider: every one not already marked retired. */
function liveModels(provider: string): string[] {
  return getStaticProviderModels(provider)
    .filter((model) => model.sunset?.status !== 'deprecated')
    .map((model) => model.id)
}

function retiredModels(provider: string): string[] {
  return getStaticProviderModels(provider)
    .filter((model) => model.sunset?.status === 'deprecated')
    .map((model) => model.id)
}

/** A live model of `provider` in the given sunset tier (`undefined` for a current one). */
function liveModel(provider: string, tier: 'legacy' | undefined): string {
  const model = liveModels(provider).find((id) => getModelSunsetStatus(id) === tier)
  if (!model) throw new Error(`the catalog has no ${tier ?? 'current'} ${provider} model`)
  return model
}

interface ProviderRequest {
  url: URL
  method: string
  body: Record<string, unknown> | undefined
}

type ProviderHandler = (request: ProviderRequest) => Response | Promise<Response>

const listing = (ids: string[], fields: (id: string) => object = () => ({})) =>
  jsonResponse({ object: 'list', data: ids.map((id) => ({ id, ...fields(id) })) })

/** The model id at the end of a lookup or record path. */
const lookedUp = (url: URL) => decodeURIComponent(url.pathname.split('/').at(-1) ?? '')

/** Answers a list read with `list`, and a lookup of one model with that model. */
const listedProvider =
  (list: () => Response): ProviderHandler =>
  ({ url }) =>
    url.pathname === '/v1/models' ? list() : jsonResponse({ id: lookedUp(url) })

/** Anthropic's documented `ModelInfo`, with the lifecycle fields this check reads. */
const anthropicModel = (id: string, lifecycle = 'active', retiresAt: string | null = null) =>
  jsonResponse({
    type: 'model',
    id,
    display_name: id,
    created_at: '2026-01-01T00:00:00Z',
    lifecycle,
    deprecated_at: lifecycle === 'active' ? null : '2026-11-01T00:00:00Z',
    retires_at: retiresAt,
  })

/** Every provider serving every live catalog model, with nothing announced. */
const SERVING: Record<string, ProviderHandler> = {
  'api.openai.com': listedProvider(() =>
    listing(liveModels('openai'), () => ({ shutdown_date: null }))
  ),
  'api.anthropic.com': ({ url }) => anthropicModel(lookedUp(url)),
  'api.x.ai': listedProvider(() => listing(liveModels('xai'))),
  'api.moonshot.ai': listedProvider(() => listing(liveModels('kimi'))),
  'generativelanguage.googleapis.com': () =>
    jsonResponse({ candidates: [], usageMetadata: { promptTokenCount: 2 } }),
  'api.z.ai': () => jsonResponse({ choices: [] }),
  'api.fireworks.ai': ({ url }) =>
    jsonResponse({ name: url.pathname.slice('/v1/'.length), supportsServerless: true }),
}

let requests: ProviderRequest[] = []

/** Stubs every provider host, `overrides` replacing the serving default per host. */
function serve(overrides: Record<string, ProviderHandler> = {}) {
  const handlers = { ...SERVING, ...overrides }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      const request = {
        url,
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      }
      requests.push(request)
      const handler = handlers[url.host]
      if (!handler) throw new Error(`unexpected request to ${url.host}`)
      return handler(request)
    })
  )
}

/** The model a Gemini probe asked about. */
const geminiModel = (url: URL) => /\/models\/([^:]+):generateContent$/.exec(url.pathname)?.[1]

/** Gemini answering `reply` for `model` and serving every other model. */
const geminiAnswers =
  (model: string, reply: () => Response): ProviderHandler =>
  ({ url }) =>
    geminiModel(url) === model ? reply() : jsonResponse({ candidates: [] })

const timedOut = () => {
  throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
}

describe('checkModelRetirements', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(TODAY)
    requests = []
    setEnv(PLATFORM_KEYS)
  })

  afterEach(() => {
    vi.useRealTimers()
    resetEnvMock()
  })

  it('reports nothing while every provider still serves every catalog model', async () => {
    serve()

    const report = await checkModelRetirements()

    expect(report.findings).toEqual([])
    expect(report.unread).toEqual([])
    expect(report.alert).toBeNull()
    expect(report.checkedModels).toBeGreaterThan(50)
  })

  it('checks every provider serving hosted models, or names why it does not', () => {
    const hostedProviders = new Set(getHostedModels().map((id) => findProviderFromModel(id)))

    for (const provider of hostedProviders) {
      const reason = provider ? UNCHECKED_HOSTED_PROVIDERS[provider] : undefined
      expect({
        provider,
        covered: RETIREMENT_PROVIDERS.includes(String(provider)) || !!reason,
      }).toEqual({
        provider,
        covered: true,
      })
    }
  })

  it.each([
    [
      'OpenAI no longer lists or resolves',
      'not-found',
      'openai',
      (gone: string): ProviderHandler =>
        ({ url }) =>
          url.pathname === '/v1/models'
            ? listing(liveModels('openai').filter((id) => id !== gone))
            : lookedUp(url) === gone
              ? jsonResponse({ error: { code: 'model_not_found' } }, 404)
              : jsonResponse({ id: lookedUp(url) }),
    ],
    [
      'Anthropic marks retired',
      'retired',
      'anthropic',
      (gone: string): ProviderHandler =>
        ({ url }) =>
          anthropicModel(lookedUp(url), lookedUp(url) === gone ? 'retired' : 'active'),
    ],
    [
      'Anthropic no longer resolves',
      'not-found',
      'anthropic',
      (gone: string): ProviderHandler =>
        ({ url }) =>
          lookedUp(url) === gone
            ? jsonResponse({ type: 'error', error: { type: 'not_found_error' } }, 404)
            : anthropicModel(lookedUp(url)),
    ],
  ])('reports a model %s as %s', async (_case, reason, provider, handler) => {
    const gone = liveModel(provider, undefined)
    serve({ [`api.${provider}.com`]: handler(gone) })

    const report = await checkModelRetirements()

    expect(report.findings).toEqual([
      expect.objectContaining({ provider, model: gone, reason, urgent: true }),
    ])
    expect(report.alert?.subject).toContain('1 catalog model')
    expect(report.alert?.message).toContain(gone)
    expect(report.alert?.message).toContain(
      reason === 'not-found' ? 'verify, then mark it deprecated' : 'mark it deprecated'
    )
  })

  it('keeps a model the list omits but the provider still resolves, as for an alias', async () => {
    const alias = liveModels('xai')[0]
    serve({
      'api.x.ai': listedProvider(() => listing(liveModels('xai').filter((id) => id !== alias))),
    })

    const report = await checkModelRetirements()

    expect(report.findings).toEqual([])
    expect(requests.map((request) => request.url.pathname)).toContain(
      `/v1/models/${encodeURIComponent(alias)}`
    )
  })

  it('trusts no lookup 404 from a provider whose lookup does not resolve its own listed ids', async () => {
    const unlisted = liveModels('kimi')[0]
    serve({
      'api.moonshot.ai': ({ url }) =>
        url.pathname === '/v1/models'
          ? listing(liveModels('kimi').filter((id) => id !== unlisted))
          : jsonResponse({ error: { type: 'resource_not_found_error' } }, 404),
    })

    const report = await checkModelRetirements()

    expect(report.findings).toEqual([])
    expect(report.unread).toContainEqual({
      provider: 'kimi',
      model: unlisted,
      evidence: 'lookup unavailable, HTTP 404',
      lasting: true,
    })
  })

  it('reads every model refused at once as one blind spot, not as each model retired', async () => {
    serve({ 'api.fireworks.ai': () => jsonResponse({ code: 5, message: 'not found' }, 404) })

    const report = await checkModelRetirements()

    expect(report.findings).toEqual([])
    expect(report.unread).toContainEqual(
      expect.objectContaining({ provider: 'fireworks', lasting: true })
    )
    expect(report.alert?.subject).toBe('Retired-model check cannot read 1 source')
  })

  it('reads an Anthropic model without a known lifecycle as unreadable, not as current', async () => {
    const model = liveModel('anthropic', undefined)
    serve({
      'api.anthropic.com': ({ url }) =>
        lookedUp(url) === model
          ? jsonResponse({ type: 'model', id: model, display_name: model })
          : anthropicModel(lookedUp(url)),
    })

    const report = await checkModelRetirements()

    expect(report.findings).toEqual([])
    expect(report.unread).toContainEqual({
      provider: 'anthropic',
      model,
      evidence: 'unexpected response',
      lasting: true,
    })
  })

  it.each([
    ['a lasting failure, as a lasting blind spot', '1113', 429, true],
    ['a passing failure, as a passing one', '1305', 503, false],
  ])(
    'reads one refusal while every other model failed with %s',
    async (_case, code, status, lasting) => {
      const [refused] = liveModels('zai')
      serve({
        'api.z.ai': ({ body }) =>
          body?.model === refused
            ? jsonResponse({ error: { code: '1211' } }, 400)
            : jsonResponse({ error: { code } }, status),
      })

      const report = await checkModelRetirements()

      expect(report.findings).toEqual([])
      expect(report.unread).toContainEqual(expect.objectContaining({ provider: 'zai', lasting }))
    }
  )

  describe('an announced shutdown date', () => {
    const shutdownOn = (model: string, date: string) =>
      serve({
        'api.openai.com': listedProvider(() =>
          listing(liveModels('openai'), (id) => ({ shutdown_date: id === model ? date : null }))
        ),
      })

    it.each([
      ['a current model, two months out', 'retirement-announced', undefined, '2027-02-15'],
      ['a current model, within two weeks', 'retires-soon', undefined, '2026-12-28'],
      ['a legacy model, within two weeks', 'retires-soon', 'legacy', '2026-12-30'],
      ['a legacy model, already past', 'retires-soon', 'legacy', '2026-12-10'],
    ] as const)('flags %s as %s', async (_case, reason, tier, date) => {
      const model = liveModel('openai', tier)
      shutdownOn(model, date)

      const report = await checkModelRetirements()

      expect(report.findings).toEqual([
        expect.objectContaining({
          provider: 'openai',
          model,
          reason,
          retiresOn: date,
          urgent: false,
        }),
      ])
      expect(report.alert?.message).toContain(date)
    })

    it.each([
      ['a legacy model until two weeks out', 'legacy', '2027-01-15'],
      ['a current model more than 90 days out', undefined, '2027-04-01'],
    ] as const)('stays quiet about %s', async (_case, tier, date) => {
      shutdownOn(liveModel('openai', tier), date)

      expect((await checkModelRetirements()).findings).toEqual([])
    })

    it("reports Anthropic's deprecated lifecycle with its scheduled retirement", async () => {
      const model = liveModel('anthropic', undefined)
      serve({
        'api.anthropic.com': ({ url }) =>
          lookedUp(url) === model
            ? anthropicModel(model, 'deprecated', '2027-02-01T00:00:00Z')
            : anthropicModel(lookedUp(url)),
      })

      expect((await checkModelRetirements()).findings).toEqual([
        expect.objectContaining({
          provider: 'anthropic',
          model,
          reason: 'retirement-announced',
          retiresOn: '2027-02-01',
        }),
      ])
    })
  })

  describe('a one-token Gemini probe', () => {
    it.each([
      [
        'a 404 as not found, to verify',
        () => jsonResponse({ error: { code: 404, status: 'NOT_FOUND' } }, 404),
        'not-found',
      ],
      [
        'the RETIRED stage as retired',
        () => jsonResponse({ modelStatus: { modelStage: 'RETIRED' } }),
        'retired',
      ],
    ])('reports %s', async (_case, reply, reason) => {
      const model = liveModels('google')[0]
      serve({ 'generativelanguage.googleapis.com': geminiAnswers(model, reply) })

      expect((await checkModelRetirements()).findings).toEqual([
        expect.objectContaining({ provider: 'google', model, reason }),
      ])
    })

    it('reports the retirement time a LEGACY model carries', async () => {
      const model = liveModel('google', undefined)
      serve({
        'generativelanguage.googleapis.com': geminiAnswers(model, () =>
          jsonResponse({
            candidates: [],
            modelStatus: { modelStage: 'LEGACY', retirementTime: '2027-03-01T00:00:00Z' },
          })
        ),
      })

      expect((await checkModelRetirements()).findings).toEqual([
        expect.objectContaining({
          provider: 'google',
          model,
          reason: 'retirement-announced',
          retiresOn: '2027-03-01',
        }),
      ])
    })

    it.each([
      ['a preview model shut down within 90 days', 'PREVIEW', '2027-02-20', 'retirement-announced'],
      [
        'an unrecognized stage with a date as a real date',
        'SUNSETTING',
        '2027-02-20',
        'retirement-announced',
      ],
      ['a stable model, earliest shutdown a month out', 'STABLE', '2027-01-20', undefined],
      [
        'a stable model, earliest shutdown within two weeks',
        'STABLE',
        '2026-12-26',
        'retires-soon',
      ],
      ['a stable model, earliest shutdown already past', 'STABLE', '2026-12-01', undefined],
    ])('reads %s', async (_case, modelStage, date, reason) => {
      const model = liveModel('google', undefined)
      serve({
        'generativelanguage.googleapis.com': geminiAnswers(model, () =>
          jsonResponse({
            candidates: [],
            modelStatus: { modelStage, retirementTime: `${date}T00:00:00Z` },
          })
        ),
      })

      expect((await checkModelRetirements()).findings).toEqual(
        reason ? [expect.objectContaining({ model, reason, retiresOn: date })] : []
      )
    })

    it.each([
      ['a 503', () => jsonResponse({ error: { status: 'UNAVAILABLE' } }, 503), 'HTTP 503'],
      ['a 429', () => jsonResponse({ error: { status: 'RESOURCE_EXHAUSTED' } }, 429), 'HTTP 429'],
      ['a timeout', timedOut, 'timed out'],
    ])(
      'treats %s as a passing failure: unread, not retired, no alert',
      async (_case, reply, evidence) => {
        const model = liveModels('google')[0]
        serve({ 'generativelanguage.googleapis.com': geminiAnswers(model, reply) })

        const report = await checkModelRetirements()

        expect(report.findings).toEqual([])
        expect(report.alert).toBeNull()
        expect(report.unread).toContainEqual({
          provider: 'google',
          model,
          evidence,
          lasting: false,
        })
      }
    )

    it.each([
      [
        'a 404 that is not the API answering',
        () => new Response('<html>Not Found</html>', { status: 404 }),
        'HTTP 404',
      ],
      [
        'a refused request',
        () => jsonResponse({ error: { status: 'INVALID_ARGUMENT' } }, 400),
        'HTTP 400',
      ],
      ['an empty 200', () => new Response('', { status: 200 }), 'unexpected response'],
    ])(
      'treats %s as a blind spot: unread, not retired, alerted',
      async (_case, reply, evidence) => {
        const model = liveModels('google')[0]
        serve({ 'generativelanguage.googleapis.com': geminiAnswers(model, reply) })

        const report = await checkModelRetirements()

        expect(report.findings).toEqual([])
        expect(report.unread).toContainEqual({ provider: 'google', model, evidence, lasting: true })
        expect(report.alert?.subject).toBe('Retired-model check cannot read 1 source')
        expect(report.alert?.message).toContain(model)
      }
    )
  })

  describe('a one-token Z.ai probe', () => {
    const zaiAnswers =
      (model: string, reply: () => Response): ProviderHandler =>
      ({ body }) =>
        body?.model === model ? reply() : jsonResponse({ choices: [] })

    it('reports an unknown-model refusal as retired', async () => {
      const model = liveModels('zai')[0]
      serve({
        'api.z.ai': zaiAnswers(model, () =>
          jsonResponse({ error: { code: '1211', message: 'Unknown Model' } }, 400)
        ),
      })

      expect((await checkModelRetirements()).findings).toEqual([
        expect.objectContaining({ provider: 'zai', model, reason: 'retired' }),
      ])
    })

    it.each([
      [2, 'reports both as retired', 2],
      [8, 'reads the provider as a blind spot to verify', 0],
    ])('given %i unknown-model refusals in one run, %s', async (refusals, _outcome, findings) => {
      const refused = new Set(liveModels('zai').slice(0, refusals))
      serve({
        'api.z.ai': ({ body }) =>
          refused.has(String(body?.model))
            ? jsonResponse({ error: { code: '1211' } }, 400)
            : jsonResponse({ choices: [] }),
      })

      const report = await checkModelRetirements()

      expect(report.findings).toHaveLength(findings)
      if (findings === 0) {
        expect(report.unread).toContainEqual(
          expect.objectContaining({ provider: 'zai', lasting: true })
        )
      }
    })

    it.each([
      ['an overload', () => jsonResponse({ error: { code: '1305' } }, 429), false],
      ['an exhausted balance', () => jsonResponse({ error: { code: '1113' } }, 429), true],
      ['another 400', () => jsonResponse({ error: { code: '1214' } }, 400), true],
    ])('treats %s as unread', async (_case, reply, lasting) => {
      const model = liveModels('zai')[0]
      serve({ 'api.z.ai': zaiAnswers(model, reply) })

      const report = await checkModelRetirements()

      expect(report.findings).toEqual([])
      expect(report.unread).toContainEqual(
        expect.objectContaining({ provider: 'zai', model, lasting })
      )
    })
  })

  describe('a Fireworks model record', () => {
    const model = liveModels('fireworks')[0]
    const wireName = resolveFireworksWireModel(model.replace(/^fireworks\//, ''))
    const fireworksAnswers =
      (reply: () => Response): ProviderHandler =>
      ({ url }) =>
        url.pathname === `/v1/${wireName}`
          ? reply()
          : jsonResponse({ name: url.pathname, supportsServerless: true })

    it('reads a record without supportsServerless as unreadable, not as current', async () => {
      serve({ 'api.fireworks.ai': fireworksAnswers(() => jsonResponse({ name: wireName })) })

      const report = await checkModelRetirements()

      expect(report.findings).toEqual([])
      expect(report.unread).toContainEqual({
        provider: 'fireworks',
        model,
        evidence: 'unexpected response',
        lasting: true,
      })
    })

    it.each([
      [
        'a 404 as not found, to verify',
        () => jsonResponse({ code: 5, message: 'not found' }, 404),
        'not-found',
      ],
      [
        'a model no longer served serverless as retired',
        () => jsonResponse({ supportsServerless: false }),
        'retired',
      ],
    ])('reports %s', async (_case, reply, reason) => {
      serve({ 'api.fireworks.ai': fireworksAnswers(reply) })

      expect((await checkModelRetirements()).findings).toEqual([
        expect.objectContaining({ provider: 'fireworks', model, reason }),
      ])
    })

    it.each([
      ['a full date', { year: 2026, month: 12, day: 21 }, 'retires-soon', '2026-12-21'],
      [
        'a month without a day as its 1st',
        { year: 2027, month: 2 },
        'retirement-announced',
        '2027-02-01',
      ],
      [
        'a year alone as a retirement without a date',
        { year: 2027 },
        'retirement-announced',
        undefined,
      ],
      ['an unset date as nothing', { year: 0, month: 0, day: 0 }, undefined, undefined],
      ['a day with no month as nothing', { year: 2027, day: 3 }, undefined, undefined],
      ['a day the month lacks as nothing', { year: 2027, month: 2, day: 31 }, undefined, undefined],
      ['a month past 12 as nothing', { year: 2027, month: 13, day: 1 }, undefined, undefined],
    ])('reads %s', async (_case, deprecationDate, reason, retiresOn) => {
      serve({
        'api.fireworks.ai': fireworksAnswers(() =>
          jsonResponse({ supportsServerless: true, deprecationDate })
        ),
      })

      expect((await checkModelRetirements()).findings).toEqual(
        reason ? [expect.objectContaining({ model, reason, retiresOn })] : []
      )
    })
  })

  it('still reports other providers when one cannot be read at all', async () => {
    const gone = liveModels('google')[0]
    serve({
      'api.openai.com': () => jsonResponse({ error: { type: 'server_error' } }, 503),
      'generativelanguage.googleapis.com': geminiAnswers(gone, () =>
        jsonResponse({ error: { status: 'NOT_FOUND' } }, 404)
      ),
    })

    const report = await checkModelRetirements()

    expect(report.findings).toEqual([
      expect.objectContaining({ provider: 'google', model: gone, reason: 'not-found' }),
    ])
    expect(report.unread).toContainEqual({
      provider: 'openai',
      evidence: 'HTTP 503',
      lasting: false,
    })
    expect(report.alert?.message).toContain('openai')
  })

  it('skips a provider this deployment holds no key for, without calling it', async () => {
    setEnv({ XAI_API_KEY_1: undefined })
    serve()

    const report = await checkModelRetirements()

    expect(requests.some((request) => request.url.host === 'api.x.ai')).toBe(false)
    expect(report.unread).toContainEqual({
      provider: 'xai',
      evidence: 'no platform key',
      lasting: true,
    })
    expect(report.alert?.subject).toBe('Retired-model check cannot read 1 source')
  })

  it('probes only models not yet retired, each for at most one output token', async () => {
    serve()

    await checkModelRetirements()

    const geminiProbes = requests.filter((request) => request.url.host.startsWith('generative'))
    const zaiProbes = requests.filter((request) => request.url.host === 'api.z.ai')
    expect(geminiProbes.map((probe) => geminiModel(probe.url)).sort()).toEqual(
      liveModels('google').sort()
    )
    expect(zaiProbes.map((probe) => probe.body?.model).sort()).toEqual(liveModels('zai').sort())
    const probed = new Set([
      ...geminiProbes.map((probe) => geminiModel(probe.url)),
      ...zaiProbes.map((probe) => probe.body?.model),
    ])
    const retired = retiredModels('google')
    expect(retired.length).toBeGreaterThan(0)
    expect(retired.filter((model) => probed.has(model))).toEqual([])
    for (const probe of geminiProbes) {
      expect(probe.body?.generationConfig).toEqual({ maxOutputTokens: 1 })
    }
    for (const probe of zaiProbes) expect(probe.body?.max_tokens).toBe(1)
  })

  it('never copies a key or provider error text into the report', async () => {
    const echo = (key: string) => () =>
      jsonResponse({ error: { message: `Incorrect API key provided: ${key}` } }, 401)
    serve({
      'api.openai.com': echo(PLATFORM_KEYS.OPENAI_API_KEY_1),
      'api.z.ai': ({ body }) =>
        body?.model === liveModels('zai')[0]
          ? jsonResponse({ error: { code: `bad key ${PLATFORM_KEYS.ZAI_API_KEY_1}` } }, 401)
          : jsonResponse({ choices: [] }),
      'generativelanguage.googleapis.com': geminiAnswers(liveModels('google')[0], () =>
        jsonResponse(
          {
            error: {
              status: 'NOT_FOUND',
              message: `key ${PLATFORM_KEYS.GEMINI_API_KEY_1} not found`,
            },
          },
          404
        )
      ),
    })

    const report = await checkModelRetirements()
    const serialized = JSON.stringify(report)

    expect(report.findings).toHaveLength(1)
    for (const key of Object.values(PLATFORM_KEYS)) expect(serialized).not.toContain(key)
    expect(serialized).not.toContain('Incorrect API key')
  })
})
