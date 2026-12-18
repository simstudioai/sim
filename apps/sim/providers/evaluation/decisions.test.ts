import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { UserFile } from '@/executor/types'
import type { EvaluationQuestions } from '@/providers/evaluation/types'
import { googleProvider } from '@/providers/google'
import { openaiProvider } from '@/providers/openai'
import type { ProviderRequest } from '@/providers/types'
import { vertexDecisionsAdapter } from '@/providers/vertex/decisions'

const QUESTIONS: EvaluationQuestions = {
  route: {
    type: 'choice',
    instructions: 'Which team?',
    criteria: { billing: 'Payments', support: null },
  },
  urgency: { type: 'score', instructions: 'How urgent?', criteria: ['Low', { label: 'High' }] },
  refund: {
    type: 'noul',
    instructions: 'Is a refund due?',
    criteria: { true: 'Charged twice', false: 'Charged once' },
  },
}
const ANSWERS = {
  route: {
    type: 'choice',
    choice: 'billing',
    probabilities: { billing: 0.9, support: 0.1 },
    confidence: 0.8,
  },
  urgency: {
    type: 'score',
    score: 0.25,
    legend: { '0': 'Low', '1': '{"label":"High"}' },
    probabilities: { '0': 0.75, '1': 0.25 },
    confidence: 0.5,
  },
  refund: { type: 'noul', noul: 0.97 },
}
const GEMINI_RESPONSE = {
  answers: {
    refund: { ...ANSWERS.refund, confidence: 0.97 },
    urgency: ANSWERS.urgency,
    route: ANSWERS.route,
  },
  usage: { total_input_tokens: 1_000_000, total_output_tokens: 0 },
}
const OPENAI_RESPONSE = {
  model: 'gpt-6-luna',
  answers: [
    {
      type: 'choice',
      name: 'route',
      choice: 'billing',
      probabilities: [
        { value: 'billing', probability: 0.9 },
        { value: 'support', probability: 0.1 },
      ],
      confidence: 0.8,
    },
    {
      type: 'score',
      name: 'urgency',
      score: 0.25,
      probabilities: [
        { value: 0, label: 'Low', probability: 0.75 },
        { value: 1, label: '{"label":"High"}', probability: 0.25 },
      ],
      confidence: 0.5,
    },
    { type: 'predicate', name: 'refund', probability: 0.97 },
  ],
  usage: {
    input_tokens: 10_000,
    input_tokens_details: { cached_tokens: 4_000, cache_write_tokens: 2_000 },
    output_tokens: 0,
    total_tokens: 10_000,
  },
}
const VENDORS = [
  { provider: googleProvider, model: 'gemini-decision-2', response: GEMINI_RESPONSE },
  { provider: openaiProvider, model: 'gpt-6-luna-decisions', response: OPENAI_RESPONSE },
]
const fetchMock = vi.fn<typeof fetch>()

const PNG_BYTES = 'iVBORw0KGgo='
const PDF_BYTES = 'JVBERi0xLjQ='

function storedFile(name: string, type: string, base64?: string): UserFile {
  return { id: name, name, url: `/files/${name}`, size: 8, type, key: `execution/${name}`, base64 }
}
const PHOTO = storedFile('damage.png', 'image/png', PNG_BYTES)
const RECEIPT = storedFile('receipt.pdf', 'application/pdf', PDF_BYTES)

function evaluate(
  vendor: (typeof VENDORS)[number],
  evaluation: ProviderRequest['evaluation'] = { state: { order: 12 }, questions: QUESTIONS }
) {
  return vendor.provider.executeRequest({ model: vendor.model, apiKey: 'test-key', evaluation })
}

function sentBody() {
  return JSON.parse(String(fetchMock.mock.calls[0][1]?.body))
}

describe('Gemini and OpenAI decisions', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })

  it.each(VENDORS)('returns the same answers, in question order, from $model', async (vendor) => {
    fetchMock.mockResolvedValue(Response.json(vendor.response))
    const result = await evaluate(vendor)
    expect(result).toMatchObject({ model: vendor.model, content: JSON.stringify(ANSWERS) })
  })

  it('sends Gemini its own criteria names and JSON as text', async () => {
    fetchMock.mockResolvedValue(Response.json(GEMINI_RESPONSE))
    await evaluate(VENDORS[0])
    expect(sentBody()).toEqual({
      model: 'gemini-decision-2',
      input: '{"order":12}',
      questions: {
        route: { ...QUESTIONS.route, criteria: { billing: 'Payments', support: '' } },
        urgency: {
          type: 'score',
          instructions: 'How urgent?',
          criteria: ['Low', '{"label":"High"}'],
        },
        refund: {
          type: 'noul',
          instructions: 'Is a refund due?',
          criteria: { true_description: 'Charged twice', false_description: 'Charged once' },
        },
      },
    })
  })

  it('sends OpenAI the served model, named questions, and yes/no criteria as instructions', async () => {
    fetchMock.mockResolvedValue(Response.json(OPENAI_RESPONSE))
    await evaluate(VENDORS[1])
    expect(sentBody()).toEqual({
      model: 'gpt-6-luna',
      input: '{"order":12}',
      questions: [
        {
          type: 'choice',
          name: 'route',
          instructions: 'Which team?',
          choices: [{ value: 'billing', description: 'Payments' }, { value: 'support' }],
        },
        {
          type: 'score',
          name: 'urgency',
          instructions: 'How urgent?',
          levels: [{ label: 'Low' }, { label: '{"label":"High"}' }],
        },
        {
          type: 'predicate',
          name: 'refund',
          instructions: 'Is a refund due?\nTrue means: Charged twice\nFalse means: Charged once',
        },
      ],
    })
  })

  it('sends Gemini images and PDFs as content blocks after the state', async () => {
    fetchMock.mockResolvedValue(Response.json(GEMINI_RESPONSE))
    await evaluate(VENDORS[0], {
      state: { order: 12 },
      questions: QUESTIONS,
      files: [PHOTO, RECEIPT],
    })
    expect(sentBody().input).toEqual([
      { type: 'text', text: '{"order":12}' },
      { type: 'image', data: PNG_BYTES, mime_type: 'image/png' },
      { type: 'document', data: PDF_BYTES, mime_type: 'application/pdf' },
    ])
  })

  it('sends Vertex AI the same content blocks under its bare model name', () => {
    const body = vertexDecisionsAdapter('acme', 'us').buildBody({
      model: 'vertex/gemini-decision-2',
      state: 'Delivered parcel',
      questions: { damaged: { type: 'noul', instructions: 'Is the parcel damaged?' } },
      media: [{ type: 'image', mimeType: 'image/png', data: PNG_BYTES }],
    })
    expect(body).toMatchObject({
      model: 'gemini-decision-2',
      input: [
        { type: 'text', text: 'Delivered parcel' },
        { type: 'image', data: PNG_BYTES, mime_type: 'image/png' },
      ],
    })
  })

  it('sends OpenAI an image as a data URL in a user message after the state', async () => {
    fetchMock.mockResolvedValue(Response.json(OPENAI_RESPONSE))
    await evaluate(VENDORS[1], { state: { order: 12 }, questions: QUESTIONS, files: [PHOTO] })
    expect(sentBody().input).toEqual([
      {
        role: 'user',
        content: [
          { type: 'input_text', text: '{"order":12}' },
          { type: 'input_image', image_url: `data:image/png;base64,${PNG_BYTES}` },
        ],
      },
    ])
  })

  it.each([
    { vendor: VENDORS[1], file: RECEIPT, message: "can't read document files" },
    {
      vendor: VENDORS[0],
      file: storedFile('notes.txt', 'text/plain', 'bm90ZXM='),
      message: 'PDF documents only',
    },
    {
      vendor: VENDORS[0],
      file: storedFile('call.mp3', 'audio/mpeg', 'SUQz'),
      message: "can't read audio files",
    },
  ])('$vendor.model refuses $file.name before sending it', async ({ vendor, file, message }) => {
    await expect(
      evaluate(vendor, { state: 'x', questions: QUESTIONS, files: [file] })
    ).rejects.toThrow(message)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(VENDORS)('never sends $model a file name, only its bytes and type', async (vendor) => {
    fetchMock.mockResolvedValue(Response.json(vendor.response))
    const named = storedFile('private-secret-value.png', 'image/png', PNG_BYTES)
    await evaluate(vendor, { state: 'x', questions: QUESTIONS, files: [named] })
    expect(JSON.stringify(sentBody())).not.toContain('private-secret-value')
  })

  it('sends only bytes from storage, never a URL a file carries', async () => {
    const linked = {
      ...storedFile('photo.png', 'image/png'),
      remoteUrl: 'https://example.com/p.png',
    }
    await expect(
      evaluate(VENDORS[0], { state: 'x', questions: QUESTIONS, files: [linked] })
    ).rejects.toThrow('could not be read')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('names each size when the files pass the per-request limit', async () => {
    const large = Buffer.alloc(8 * 1024 * 1024)
    Buffer.from(PNG_BYTES, 'base64').copy(large)
    const big = (name: string) => storedFile(name, 'image/png', large.toString('base64'))
    await expect(
      evaluate(VENDORS[0], {
        state: 'x',
        questions: QUESTIONS,
        files: [big('a.png'), big('b.png')],
      })
    ).rejects.toThrow('total 16MB ("a.png" 8MB, "b.png" 8MB), over the 15MB limit')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('allows file bytes on top of the 10 MiB limit for the rest of the request', async () => {
    fetchMock.mockResolvedValue(Response.json(GEMINI_RESPONSE))
    const photo = Buffer.alloc(9 * 1024 * 1024)
    Buffer.from(PNG_BYTES, 'base64').copy(photo)
    const file = storedFile('photo.png', 'image/png', photo.toString('base64'))
    await evaluate(VENDORS[0], { state: 'x', questions: QUESTIONS, files: [file] })
    expect(fetchMock).toHaveBeenCalledOnce()

    const state = 'x'.repeat(10 * 1024 * 1024)
    await expect(evaluate(VENDORS[0], { state, questions: QUESTIONS })).rejects.toThrow(
      'exceeds the size'
    )
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('keeps the other answers when OpenAI declines one question', async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        ...OPENAI_RESPONSE,
        answers: [{ type: 'refusal', name: 'route' }, ...OPENAI_RESPONSE.answers.slice(1)],
      })
    )
    expect(await evaluate(VENDORS[1])).toMatchObject({
      answers: { ...ANSWERS, route: { type: 'refusal' } },
    })
  })

  it('charges decision input rates, with cache reads and writes priced apart', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(GEMINI_RESPONSE))
    expect(await evaluate(VENDORS[0])).toMatchObject({
      tokens: { input: 1_000_000, output: 0, total: 1_000_000 },
      cost: { input: 0.1, output: 0, total: 0.1 },
    })
    fetchMock.mockResolvedValueOnce(Response.json(OPENAI_RESPONSE))
    expect(await evaluate(VENDORS[1])).toMatchObject({
      tokens: { input: 4_000, cacheRead: 4_000, cacheWrite: 2_000, output: 0, total: 10_000 },
      cost: { input: 0.00069, output: 0, total: 0.00069 },
    })
  })

  describe.each(VENDORS)('$model limits', (vendor) => {
    const noul = { type: 'noul', instructions: 'Is it?' }
    it.each([
      ['an empty state', { state: '', questions: { a: noul } }, 'non-empty'],
      [
        'a one-option Choice',
        {
          state: 'x',
          questions: { a: { type: 'choice', instructions: 'Which?', criteria: { only: null } } },
        },
        'at least 2 options',
      ],
      [
        'too many questions',
        {
          state: 'x',
          questions: Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`q${i}`, noul])),
        },
        'questions per request',
      ],
    ])('refuses %s before sending it', async (_case, evaluation, message) => {
      await expect(evaluate(vendor, evaluation)).rejects.toThrow(message)
      expect(fetchMock).not.toHaveBeenCalled()
    })
  })

  it.each([
    ['question IDs', { 'two words': { type: 'noul', instructions: 'Is it?' } }],
    [
      'Choice options',
      { a: { type: 'choice', instructions: 'Which?', criteria: { ok: null, ' padded': null } } },
    ],
    [
      'Choice options',
      {
        a: {
          type: 'choice',
          instructions: 'Which?',
          criteria: { ok: null, 'non\u00a0break': null },
        },
      },
    ],
    ['Score levels', { a: { type: 'score', instructions: 'How?', criteria: ['Low', ' '] } }],
    ['need instructions', { a: { type: 'noul', instructions: '' } }],
  ])('refuses %s Gemini would reject', async (message, questions) => {
    await expect(evaluate(VENDORS[0], { state: 'x', questions })).rejects.toThrow(message)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not retry an exhausted OpenAI balance', async () => {
    fetchMock.mockResolvedValue(
      Response.json({ error: { code: 'insufficient_quota' } }, { status: 429 })
    )
    await expect(evaluate(VENDORS[1])).rejects.toThrow('HTTP 429, insufficient_quota')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it.each([
    [{ code: 'safety' }, 'safety'],
    [{ code: 400, details: [{ reason: 'API_KEY_INVALID' }] }, 'API_KEY_INVALID'],
  ])('reports the code of %j but never its message', async (error, code) => {
    fetchMock.mockResolvedValue(
      Response.json({ error: { ...error, message: 'private customer text' } }, { status: 400 })
    )
    await expect(evaluate(VENDORS[0])).rejects.toMatchObject({
      message: `Google evaluation failed (HTTP 400, ${code})`,
    })
  })

  it.each([
    'The input token count exceeds the maximum number of tokens allowed (262144).',
    'Decision input exceeds the token limit.',
  ])('explains an input over the token limit: %s', async (message) => {
    fetchMock.mockResolvedValue(
      Response.json({ error: { code: 'invalid_request', message } }, { status: 400 })
    )
    await expect(evaluate(VENDORS[0])).rejects.toThrow('exceed the model token limit')
  })
})
