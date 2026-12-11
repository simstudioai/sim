import { createDeferred } from '@sim/testing/helpers/deferred'
import { jsonResponse } from '@sim/testing/helpers/http'
import {
  inputValidationMock,
  inputValidationMockFns,
} from '@sim/testing/mocks/input-validation.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)

import { downloadFalMedia, type FalCostRecorder, runFalQueue } from '@/lib/media/falai'
import { generateFalAudio } from '@/lib/media/falai-audio'
import { generateFalVideo } from '@/lib/media/falai-video'

const FAL_KEY_USE = { tool: 'generate_video', envVarName: 'FALAI_API_KEY' } as const
const HOSTED_KEY = { envVarName: FAL_KEY_USE.envVarName }
const CANCEL_URL = 'https://queue.fal.run/fal-ai/model/requests/req-1/cancel'
const STATUS_URL = 'https://queue.fal.run/fal-ai/model/requests/req-1/status'

interface FalCall {
  url: string
  method: string
  headers: Record<string, string>
}

/**
 * A fal queue whose request is accepted and then never finishes: every status poll reports
 * IN_PROGRESS, or (`statusHangs`) never answers at all until its signal aborts.
 */
function stubStuckFalQueue(options: { statusHangs?: boolean } = {}) {
  const calls: FalCall[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({
        url,
        method: init.method ?? 'GET',
        headers: (init.headers ?? {}) as Record<string, string>,
      })
      if (init.method === 'POST')
        return jsonResponse({
          request_id: 'req-1',
          status_url: STATUS_URL,
          cancel_url: CANCEL_URL,
        })
      if (init.method === 'PUT') return jsonResponse({ status: 'CANCELLATION_REQUESTED' }, 202)
      if (options.statusHangs)
        return new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
        })
      return jsonResponse({ status: 'IN_PROGRESS' })
    })
  )
  const statusPolls = () => calls.filter((call) => call.url === STATUS_URL).length
  const cancels = () => calls.filter((call) => call.method === 'PUT')
  return { calls, statusPolls, cancels }
}

describe('runFalQueue on a request that never finishes', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('stops polling and cancels the request once its caller gives up', async () => {
    const fal = stubStuckFalQueue()
    const caller = new AbortController()
    const generation = runFalQueue(
      'fal-ai/model',
      { prompt: 'p' },
      'key',
      FAL_KEY_USE,
      caller.signal
    )
    const outcome = generation.then(
      () => 'resolved',
      () => 'rejected'
    )

    await vi.advanceTimersByTimeAsync(9_500)
    expect(fal.statusPolls()).toBe(3)
    caller.abort(new Error('watchdog'))
    await vi.advanceTimersByTimeAsync(0)

    expect(await outcome).toBe('rejected')
    expect(fal.cancels()).toEqual([expect.objectContaining({ url: CANCEL_URL })])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fal.statusPolls()).toBe(3)
  })

  it('ends a poll that never answers when its caller gives up', async () => {
    const fal = stubStuckFalQueue({ statusHangs: true })
    const caller = new AbortController()
    const generation = runFalQueue(
      'fal-ai/model',
      { prompt: 'p' },
      'key',
      FAL_KEY_USE,
      caller.signal
    )
    const outcome = generation.then(
      () => 'resolved',
      () => 'rejected'
    )

    await vi.advanceTimersByTimeAsync(3_000)
    expect(fal.statusPolls()).toBe(1)
    caller.abort(new Error('watchdog'))
    await vi.advanceTimersByTimeAsync(0)

    expect(await outcome).toBe('rejected')
    expect(fal.cancels()).toHaveLength(1)
  })

  it('fails and cancels after its own ceiling even when nothing aborts it', async () => {
    const fal = stubStuckFalQueue()
    const generation = runFalQueue('fal-ai/model', { prompt: 'p' }, 'key', FAL_KEY_USE)
    const outcome = generation.then(
      () => 'resolved',
      (error: unknown) => String(error)
    )

    await vi.advanceTimersByTimeAsync(30 * 60 * 1000)

    expect(await outcome).toContain('Fal.ai generation timed out')
    expect(fal.cancels()).toHaveLength(1)
  })

  it('submits nothing for a caller that already gave up', async () => {
    const fal = stubStuckFalQueue()

    await expect(
      runFalQueue('fal-ai/model', { prompt: 'p' }, 'key', FAL_KEY_USE, AbortSignal.abort())
    ).rejects.toThrow()
    expect(fal.calls).toEqual([])
  })

  it('cancels a request its caller gave up on while submitting it', async () => {
    const calls: string[] = []
    let accept: (response: Response) => void = () => {}
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init: RequestInit = {}) => {
        calls.push(`${init.method ?? 'GET'} ${url}`)
        if (init.method === 'POST')
          return new Promise<Response>((resolve, reject) => {
            accept = resolve
            init.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
              once: true,
            })
          })
        return Promise.resolve(jsonResponse({ status: 'CANCELLATION_REQUESTED' }, 202))
      })
    )
    const caller = new AbortController()
    const generation = runFalQueue(
      'fal-ai/model',
      { prompt: 'p' },
      'key',
      FAL_KEY_USE,
      caller.signal
    ).catch(() => 'rejected')

    await vi.advanceTimersByTimeAsync(0)
    caller.abort(new Error('watchdog'))
    accept(jsonResponse({ request_id: 'req-1', cancel_url: CANCEL_URL }))

    expect(await generation).toBe('rejected')
    expect(calls).toContain(`PUT ${CANCEL_URL}`)
  })

  it('asks fal never to start the request past that ceiling', async () => {
    const fal = stubStuckFalQueue()
    const caller = new AbortController()
    const generation = runFalQueue(
      'fal-ai/model',
      { prompt: 'p' },
      'key',
      FAL_KEY_USE,
      caller.signal
    ).catch(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    caller.abort()
    await generation

    expect(fal.calls[0]).toMatchObject({
      method: 'POST',
      headers: expect.objectContaining({ 'X-Fal-Request-Timeout': '1800' }),
    })
  })
})

describe('downloadFalMedia', () => {
  it('returns nothing for a caller that already gave up, even inline media', async () => {
    await expect(
      downloadFalMedia('data:audio/mpeg;base64,AAAA', AbortSignal.abort())
    ).rejects.toThrow()
  })

  it('ends a download still resolving its host once its caller gives up', async () => {
    inputValidationMockFns.mockValidateUrlWithDNS.mockImplementationOnce(
      (_url: string, _name: string, _profile: string, options?: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
            once: true,
          })
        })
    )
    const caller = new AbortController()
    const download = downloadFalMedia('https://media.example/out.mp3', caller.signal)

    caller.abort(new Error('watchdog'))

    await expect(download).rejects.toThrow('watchdog')
  })
})

const MEDIA_URL = 'https://media.example/out.bin'
const BILLED_NANO_USD = 40_000_000

/**
 * A fal queue whose request completes on the first poll. The billing-event lookup answers at
 * once, answers only once `answered` settles (whatever its caller does), or (`hangs`) never;
 * `unrecorded` answers with no event, as fal does before it records the charge.
 */
function stubCompletedFalQueue(
  billing: { answered?: Promise<void>; hangs?: boolean; unrecorded?: boolean } = {},
  result: Record<string, unknown> = { audio: { url: MEDIA_URL }, video: { url: MEDIA_URL } }
) {
  const billingLookups: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input)
      if (url === STATUS_URL) return jsonResponse({ status: 'COMPLETED' })
      if (url.endsWith('/requests/req-1/response')) return jsonResponse(result)
      if (!url.startsWith('https://api.fal.ai/v1/models/billing-events'))
        return jsonResponse({ request_id: 'req-1', status_url: STATUS_URL })
      billingLookups.push(url)
      if (billing.hangs)
        return new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
        })
      await billing.answered
      if (billing.unrecorded) return jsonResponse({ billing_events: [] })
      return jsonResponse({
        billing_events: [
          {
            request_id: 'req-1',
            endpoint_id: 'fal-ai/model',
            cost_estimate_nano_usd: BILLED_NANO_USD,
          },
        ],
      })
    })
  )
  return { billingLookups }
}

/** The generated media's host resolves; the download then answers with `download`. */
function stubMediaHost(download: (options: { signal?: AbortSignal }) => Promise<Response>) {
  inputValidationMockFns.mockValidateUrlWithDNS.mockResolvedValueOnce({
    isValid: true,
    resolvedIP: '203.0.113.1',
  })
  inputValidationMockFns.mockSecureFetchWithPinnedIP.mockImplementationOnce(
    (_url: string, _ip: string, options: { signal?: AbortSignal }) => download(options)
  )
}

const downloadAudio = async () =>
  new Response('audio', { headers: { 'content-type': 'audio/mpeg' } })

const startAudio = (onCost: FalCostRecorder, signal?: AbortSignal) =>
  generateFalAudio({ prompt: 'p', model: 'fal-ai/model', signal, onCost })

const generators = [
  ['audio', startAudio],
  [
    'video',
    (onCost: FalCostRecorder, signal?: AbortSignal) =>
      generateFalVideo({ prompt: 'p', signal, onCost }),
  ],
] as const

describe('billing a fal generation', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubEnv('FALAI_API_KEY', 'key')
  })
  afterEach(() => {
    vi.useRealTimers()
    inputValidationMockFns.mockValidateUrlWithDNS.mockReset()
    inputValidationMockFns.mockSecureFetchWithPinnedIP.mockReset()
  })

  it.each(generators)(
    'bills a completed %s generation once when a Stop ends its download',
    async (_kind, generate) => {
      stubCompletedFalQueue()
      stubMediaHost(
        ({ signal }) =>
          new Promise((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
          })
      )
      const onCost = vi.fn().mockResolvedValue(undefined)
      const caller = new AbortController()
      const generation = generate(onCost, caller.signal).catch((error: unknown) => error)

      await vi.advanceTimersByTimeAsync(3_000)
      expect(inputValidationMockFns.mockSecureFetchWithPinnedIP).toHaveBeenCalled()
      caller.abort(new Error('watchdog'))

      expect(await generation).toEqual(new Error('watchdog'))
      expect(onCost).toHaveBeenCalledTimes(1)
      expect(onCost).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'billing_events', costDollars: 0.04 }),
        HOSTED_KEY
      )
    }
  )

  it.each(generators)(
    'bills a completed %s generation once when its result has no media URL',
    async (_kind, generate) => {
      stubCompletedFalQueue({}, { unexpected: true })
      const onCost = vi.fn().mockResolvedValue(undefined)
      const generation = generate(onCost).catch((error: unknown) => String(error))

      await vi.advanceTimersByTimeAsync(3_000)

      expect(await generation).toMatch(/No (audio|video) URL/)
      expect(onCost).toHaveBeenCalledTimes(1)
      expect(onCost).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'billing_events' }),
        HOSTED_KEY
      )
    }
  )

  it('finishes the cost lookup of a completed generation a Stop lands in, then stops', async () => {
    const billingAnswer = createDeferred<void>()
    const fal = stubCompletedFalQueue({ answered: billingAnswer.promise })
    stubMediaHost(downloadAudio)
    const onCost = vi.fn().mockResolvedValue(undefined)
    const caller = new AbortController()
    const generation = startAudio(onCost, caller.signal).catch((error: unknown) => error)

    await vi.advanceTimersByTimeAsync(3_000)
    expect(fal.billingLookups).toHaveLength(1)
    caller.abort(new Error('watchdog'))
    billingAnswer.resolve()

    expect(await generation).toEqual(new Error('watchdog'))
    expect(onCost).toHaveBeenCalledTimes(1)
    expect(onCost).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'billing_events', costDollars: 0.04 }),
      HOSTED_KEY
    )
    expect(inputValidationMockFns.mockSecureFetchWithPinnedIP).not.toHaveBeenCalled()
  })

  it('bills the fallback floor once when the cost lookup outlasts its own bound', async () => {
    stubCompletedFalQueue({ hangs: true })
    stubMediaHost(downloadAudio)
    const onCost = vi.fn().mockResolvedValue(undefined)
    const caller = new AbortController()
    const generation = startAudio(onCost, caller.signal).catch((error: unknown) => error)

    await vi.advanceTimersByTimeAsync(3_000)
    caller.abort(new Error('watchdog'))
    await vi.advanceTimersByTimeAsync(9_999)
    expect(onCost).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)

    expect(await generation).toEqual(new Error('watchdog'))
    expect(onCost).toHaveBeenCalledTimes(1)
    expect(onCost).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'fallback_floor' }),
      HOSTED_KEY
    )
  })

  it('bills a generation that completes and downloads exactly once', async () => {
    stubCompletedFalQueue()
    stubMediaHost(downloadAudio)
    const onCost = vi.fn().mockResolvedValue(undefined)
    const generation = startAudio(onCost)

    await vi.advanceTimersByTimeAsync(3_000)
    const audio = await generation

    expect(audio.buffer.toString()).toBe('audio')
    expect(onCost).toHaveBeenCalledTimes(1)
    expect(onCost).toHaveBeenCalledWith(audio.cost, HOSTED_KEY)
  })

  it('bills nothing for a generation stopped before fal completes it', async () => {
    const fal = stubStuckFalQueue()
    const onCost = vi.fn().mockResolvedValue(undefined)
    const caller = new AbortController()
    const generation = startAudio(onCost, caller.signal).catch((error: unknown) => error)

    await vi.advanceTimersByTimeAsync(3_500)
    caller.abort(new Error('watchdog'))

    expect(await generation).toEqual(new Error('watchdog'))
    expect(fal.cancels()).toHaveLength(1)
    expect(onCost).not.toHaveBeenCalled()
  })
})

/**
 * Each request's price as fal itself states it: its request-estimate API (kling, seedance
 * tokens), its price list (veo per second) or its model page (minimax per video).
 */
const FAL_VIDEO_PRICES = [
  ['veo-3.1-fast at its defaults: 8 s, 720p, audio', {}, 1.2],
  [
    'veo-3.1 at 4k without audio',
    { model: 'veo-3.1', resolution: '4k', duration: 6, generateAudio: false },
    2.4,
  ],
  ['kling-v3-pro at its default 5 s with audio', { model: 'kling-v3-pro' }, 0.84],
  [
    'kling-v3-pro for 10 s without audio',
    { model: 'kling-v3-pro', duration: 10, generateAudio: false },
    1.12,
  ],
  [
    'seedance-2.0 for 5 s at 720p',
    { model: 'seedance-2.0', duration: 5, resolution: '720p' },
    1.5246,
  ],
  [
    'seedance-2.0-fast for 5 s at its default 720p',
    { model: 'seedance-2.0-fast', duration: 5 },
    1.21968,
  ],
  [
    'minimax-hailuo-2.3-pro, a flat price per video',
    { model: 'minimax-hailuo-2.3-pro', duration: 10 },
    0.49,
  ],
] as const

describe('pricing a Chat video before fal records its charge', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubEnv('FALAI_API_KEY', 'key')
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  async function generateUnrecorded(request: Partial<Parameters<typeof generateFalVideo>[0]>) {
    stubCompletedFalQueue({ unrecorded: true }, { unexpected: true })
    const holdCost = vi.fn().mockResolvedValue(undefined)
    const onCost = vi.fn().mockResolvedValue(undefined)
    const generation = generateFalVideo({ prompt: 'p', ...request, holdCost, onCost }).catch(
      () => undefined
    )
    await vi.advanceTimersByTimeAsync(15_000)
    await generation
    expect(holdCost).toHaveBeenCalledTimes(1)
    expect(onCost).toHaveBeenCalledTimes(1)
    const [held] = holdCost.mock.calls[0] as [number]
    const [billed] = onCost.mock.calls[0] as [{ costDollars: number; source: string }]
    return { held, billed }
  }

  it.each(FAL_VIDEO_PRICES)(
    'holds fal’s price and bills 80 percent of it: %s',
    async (_case, request, falPrice) => {
      const { held, billed } = await generateUnrecorded(request)

      expect(held).toBeCloseTo(falPrice, 4)
      expect(billed.source).toBe('list_price')
      expect(billed.costDollars).toBeCloseTo(0.8 * falPrice, 4)
    }
  )

  it('holds the longest clip and bills under the shortest when the model picks the length', async () => {
    // seedance-2.0 picks 4 to 15 s when none is given; fal bills 24 frames a second plus one,
    // at 900 tokens a 720p frame and $0.014 per thousand tokens.
    const fifteenSeconds = (15 * 24 + 1) * 900 * 0.000014
    const fourSeconds = (4 * 24 + 1) * 900 * 0.000014

    const { held, billed } = await generateUnrecorded({ model: 'seedance-2.0' })

    expect(held).toBeGreaterThanOrEqual(fifteenSeconds)
    expect(billed.costDollars).toBeLessThanOrEqual(0.8 * fourSeconds)
  })
})

describe('the speech request fal receives', () => {
  beforeEach(() => {
    vi.stubEnv('FALAI_API_KEY', 'key')
  })

  /** fal validates the submit body and rejects it; the stub records what was submitted. */
  function stubRejectingFalSubmit() {
    const submitted: Array<{ url: string; body: unknown }> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit = {}) => {
        submitted.push({ url, body: JSON.parse(String(init.body)) })
        return jsonResponse({ detail: 'rejected by stub' }, 422)
      })
    )
    return submitted
  }

  it.each([
    ['fal-ai/elevenlabs/tts/eleven-v3', { text: 'Hello there', voice: 'Aria' }],
    ['fal-ai/elevenlabs/tts/multilingual-v2', { text: 'Hello there', voice: 'Aria' }],
    [undefined, { prompt: 'Hello there', voice: 'Kore' }],
  ])('submits the text %s requires', async (model, expectedBody) => {
    const submitted = stubRejectingFalSubmit()

    await expect(
      generateFalAudio({
        prompt: 'Hello there',
        voice: expectedBody.voice,
        model,
        onCost: vi.fn(),
      })
    ).rejects.toThrow()

    expect(submitted).toEqual([
      {
        url: `https://queue.fal.run/${model ?? 'fal-ai/gemini-3.1-flash-tts'}`,
        body: expectedBody,
      },
    ])
  })

  it.each([
    ['an explicit Gemini TTS', 'fal-ai/gemini-3.1-flash-tts'],
    ['the default speech', undefined],
  ])(
    'refuses a voice %s model does not offer without submitting, naming the voices it does',
    async (_label, model) => {
      const submitted = stubRejectingFalSubmit()

      const failure = generateFalAudio({
        prompt: 'Hello there',
        voice: 'Brian',
        model,
        onCost: vi.fn(),
      })

      await expect(failure).rejects.toThrow('Voice "Brian" is not available')
      await expect(failure).rejects.toThrow('Kore')
      expect(submitted).toEqual([])
    }
  )
})
