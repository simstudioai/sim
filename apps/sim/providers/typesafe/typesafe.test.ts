import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_EVALUATION_REQUEST_BYTES } from '@/providers/evaluation/transport'
import type { EvaluationQuestions } from '@/providers/evaluation/types'
import { getHostedModels, getModelCapabilities, getProviderIcon } from '@/providers/models'
import { PROVIDER_MAX_RETRIES } from '@/providers/transport'
import type { ProviderRequest } from '@/providers/types'
import { typesafeProvider } from '@/providers/typesafe'
import { getProviderFromModel, shouldBillModelUsage } from '@/providers/utils'

const QUESTIONS: EvaluationQuestions = {
  department: {
    type: 'choice',
    instructions: 'Which team?',
    criteria: { billing: null, technical: 'Bugs' },
  },
  frustration: {
    type: 'score',
    instructions: 'How frustrated?',
    criteria: ['Calm', 'Frustrated', 'Angry'],
  },
  urgent: { type: 'noul', instructions: 'Is this urgent?' },
}
const RESULT = {
  model: 'jev-1.13.0',
  answers: {
    department: {
      type: 'choice',
      choice: 'billing',
      probabilities: { billing: 0.88, technical: 0.12 },
      confidence: 0.81,
    },
    frustration: {
      type: 'score',
      score: 1.05,
      legend: { '0': 'Calm', '1': 'Frustrated', '2': 'Angry' },
      probabilities: { '0': 0, '1': 0.95, '2': 0.05 },
      confidence: 0.92,
    },
    urgent: { type: 'noul', noul: 0.95 },
  },
  usage: { input_tokens: 318, output_tokens: 34 },
}
const REQUEST: ProviderRequest = {
  model: 'jev-1.13.0',
  apiKey: 'test-key',
  evaluation: { state: 'My payouts have been failing for three days.', questions: QUESTIONS },
}
const fetchMock = vi.fn<typeof fetch>()

describe('TypeSafe provider', () => {
  beforeEach(() => {
    fetchMock.mockReset().mockResolvedValue(Response.json(RESULT))
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each(['jev-1.13.0', 'jev-latest', 'jev-preview'])(
    'routes hosted-capable %s through native evaluation',
    async (model) => {
      expect(getProviderFromModel(model)).toBe('typesafe')
      expect(getHostedModels()).toContain(model)
      expect(shouldBillModelUsage(model)).toBe(true)
      expect(getModelCapabilities(model)).toMatchObject({ evaluation: true, memory: false })
      expect(getProviderIcon(model)).toBeDefined()
      const result = await typesafeProvider.executeRequest({ ...REQUEST, model })
      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.typesafe.ai/v1/systemone',
        expect.objectContaining({
          method: 'POST',
          redirect: 'error',
          headers: { Authorization: 'Bearer test-key', 'Content-Type': 'application/json' },
          body: JSON.stringify({ model, state: REQUEST.evaluation?.state, questions: QUESTIONS }),
        })
      )
      expect(result).toMatchObject({
        content: JSON.stringify(RESULT.answers),
        answers: RESULT.answers,
        model: RESULT.model,
        tokens: { input: 318, output: 34, total: 352 },
        timing: { iterations: 1, toolsTime: 0 },
      })
    }
  )

  it('refuses files instead of sending a request without them', async () => {
    const photo = {
      id: 'photo',
      name: 'photo.png',
      url: '/files/photo.png',
      size: 8,
      type: 'image/png',
      key: 'execution/photo.png',
      base64: 'iVBORw0KGgo=',
    }
    await expect(
      typesafeProvider.executeRequest({
        ...REQUEST,
        evaluation: { state: 'x', questions: QUESTIONS, files: [photo] },
      })
    ).rejects.toThrow(`can't read attached files such as "photo.png"`)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(['42', 'false', 'null', { text: 'Refund required' }, ['first', { second: true }]])(
    'preserves native state %j',
    async (state) => {
      await typesafeProvider.executeRequest({
        ...REQUEST,
        evaluation: { state, questions: JSON.stringify(QUESTIONS) },
      })
      expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).state).toEqual(state)
    }
  )

  it.each([
    { apiKey: undefined },
    { evaluation: undefined },
    { messages: [{ role: 'user', content: 'Chat' }] },
    { responseFormat: { name: 'response', schema: {} } },
  ] satisfies Partial<ProviderRequest>[])(
    'rejects incomplete or conversational requests before sending them',
    async (override) => {
      await expect(typesafeProvider.executeRequest({ ...REQUEST, ...override })).rejects.toThrow()
      expect(fetchMock).not.toHaveBeenCalled()
    }
  )

  it('does not echo upstream error bodies or credentials', async () => {
    fetchMock.mockResolvedValue(
      Response.json({ error: 'private provider context test-key' }, { status: 401 })
    )
    await expect(typesafeProvider.executeRequest(REQUEST)).rejects.toThrow(
      'TypeSafe evaluation failed (HTTP 401)'
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it.each([408, 429, 500, 503])('retries HTTP %s and honors Retry-After', async (status) => {
    vi.useFakeTimers()
    fetchMock.mockResolvedValueOnce(new Response(null, { status, headers: { 'retry-after': '2' } }))
    const result = typesafeProvider.executeRequest(REQUEST)
    await vi.advanceTimersByTimeAsync(1999)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(await result).toMatchObject({ answers: RESULT.answers })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it.each([400, 403, 422])('does not retry HTTP %s', async (status) => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status }))
    await expect(typesafeProvider.executeRequest(REQUEST)).rejects.toThrow(`HTTP ${status}`)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('retries connection failures within the shared provider retry budget', async () => {
    vi.useFakeTimers()
    fetchMock.mockRejectedValue(
      new TypeError('fetch failed', {
        cause: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
      })
    )
    const result = expect(typesafeProvider.executeRequest(REQUEST)).rejects.toThrow('fetch failed')
    await vi.runAllTimersAsync()
    await result
    expect(fetchMock).toHaveBeenCalledTimes(PROVIDER_MAX_RETRIES + 1)
  })

  it('stops retrying repeated server failures', async () => {
    vi.useFakeTimers()
    fetchMock.mockImplementation(async () => new Response(null, { status: 503 }))
    const result = expect(typesafeProvider.executeRequest(REQUEST)).rejects.toThrow('HTTP 503')
    await vi.runAllTimersAsync()
    await result
    expect(fetchMock).toHaveBeenCalledTimes(PROVIDER_MAX_RETRIES + 1)
  })

  it('cancels immediately during Retry-After without sending another attempt', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    fetchMock.mockResolvedValueOnce(
      new Response(null, { status: 429, headers: { 'retry-after': '30' } })
    )
    const result = expect(
      typesafeProvider.executeRequest({ ...REQUEST, abortSignal: controller.signal })
    ).rejects.toThrow('Cancelled')
    await vi.advanceTimersByTimeAsync(1)
    controller.abort(new Error('Cancelled'))
    await result
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not retry a malformed successful response', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{'))
    await expect(typesafeProvider.executeRequest(REQUEST)).rejects.toThrow()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it.each([
    { label: 'ASCII values', character: 'x', bytes: 1, key: false },
    { label: 'UTF-8 values', character: '😀', bytes: 4, key: false },
    { label: 'control-character values', character: '\u0000', bytes: 6, key: false },
    { label: 'control-character keys', character: '\u0000', bytes: 6, key: true },
    { label: 'lone-surrogate values', character: '\ud800', bytes: 6, key: false },
    { label: 'lone-surrogate keys', character: '\ud800', bytes: 6, key: true },
  ])('rejects oversized $label before serialization or HTTP', async ({ character, bytes, key }) => {
    const text = character.repeat(Math.ceil(MAX_EVALUATION_REQUEST_BYTES / bytes))
    const evaluation = { state: key ? { [text]: null } : text, questions: QUESTIONS }
    const serialize = vi.spyOn(JSON, 'stringify')
    await expect(typesafeProvider.executeRequest({ ...REQUEST, evaluation })).rejects.toThrow(
      'size or JSON complexity limit'
    )
    expect(serialize).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('honors cancellation before network access', async () => {
    await expect(
      typesafeProvider.executeRequest({ ...REQUEST, abortSignal: AbortSignal.abort() })
    ).rejects.toThrow()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('forwards cancellation to the request and bounds response allocation', async () => {
    const controller = new AbortController()
    fetchMock.mockImplementation(async (_url, init) => {
      controller.abort()
      expect(init?.signal?.aborted).toBe(true)
      throw controller.signal.reason
    })
    await expect(
      typesafeProvider.executeRequest({ ...REQUEST, abortSignal: controller.signal })
    ).rejects.toThrow()
    fetchMock.mockResolvedValue(
      new Response('{}', { headers: { 'content-length': String(11 * 1024 * 1024) } })
    )
    await expect(typesafeProvider.executeRequest(REQUEST)).rejects.toThrow('exceeds maximum size')
  })
})

describe('Evaluation answer checks', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
  })

  it.each([
    {},
    { ...RESULT.answers, unexpected: { type: 'noul', noul: 0.1 } },
    { ...RESULT.answers, department: { type: 'noul', noul: 0.1 } },
  ])('rejects mismatched answer IDs or types', async (answers) => {
    fetchMock.mockResolvedValue(Response.json({ ...RESULT, answers }))
    await expect(typesafeProvider.executeRequest(REQUEST)).rejects.toThrow('do not match')
  })

  it.each(['unknown', 'toString'])('rejects an unrequested Choice option %s', async (choice) => {
    const answers = {
      ...RESULT.answers,
      department: { type: 'choice', choice, probabilities: { [choice]: 1 }, confidence: 1 },
    }
    fetchMock.mockResolvedValue(Response.json({ ...RESULT, answers }))
    await expect(typesafeProvider.executeRequest(REQUEST)).rejects.toThrow(
      'outside the requested options'
    )
  })
})
