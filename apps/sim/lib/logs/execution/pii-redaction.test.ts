import { authInternalMock, authInternalMockFns } from '@sim/testing/mocks/auth-internal.mock'
import { resetUrlsMock, urlsMockFns } from '@sim/testing/mocks/urls.mock'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/auth/internal', () => authInternalMock)

import { PiiMaskMemo } from '@/lib/guardrails/mask-client'
import {
  BINARY_CONTENT_REDACTED_MARKER,
  PiiRedactionError,
  REDACTION_FAILED_MARKER,
  redactObjectStrings,
  redactPIIFromExecution,
} from '@/lib/logs/execution/pii-redaction'

afterAll(resetUrlsMock)

/** The mask-batch route, stubbed at `fetch`: echoes each string as `MASKED(<text>)`. */
let maskRoute: ReturnType<typeof vi.fn>

/** Every string sent to the route, in request order. */
function sentTexts(): string[] {
  return maskRoute.mock.calls.flatMap(([, init]) => JSON.parse(init.body).texts as string[])
}

beforeEach(() => {
  authInternalMockFns.mockGenerateInternalToken.mockResolvedValue('tok')
  urlsMockFns.mockGetInternalApiBaseUrl.mockReturnValue('http://app.internal:3000')
  maskRoute = vi.fn(async (_url: string, init: { body: string }) => {
    const { texts } = JSON.parse(init.body) as { texts: string[] }
    return Response.json({ masked: texts.map((t) => `MASKED(${t})`) })
  })
  vi.stubGlobal('fetch', maskRoute)
})

/** A response the route gives for input Presidio rejected: not retried. */
const rejected = () => new Response('rejected', { status: 422 })

describe('redactPIIFromExecution', () => {
  it('collects and masks string leaves recursively, preserving structure', async () => {
    const payload = {
      traceSpans: [
        {
          blockId: 'b1',
          status: 'success',
          input: { email: 'a@b.com' },
          output: { text: 'hello' },
          children: [{ blockId: 'c1', output: { nested: 'deep' } }],
        },
      ],
      finalOutput: { answer: 'world' },
      workflowInput: 'start',
    }

    const result = await redactPIIFromExecution(payload, { entityTypes: ['EMAIL_ADDRESS'] })

    const span = (result.traceSpans as any[])[0]
    expect(span.blockId).toBe('b1')
    expect(span.status).toBe('success')
    expect(span.input.email).toBe('MASKED(a@b.com)')
    expect(span.output.text).toBe('MASKED(hello)')
    expect(span.children[0].output.nested).toBe('MASKED(deep)')
    expect((result.finalOutput as any).answer).toBe('MASKED(world)')
    expect(result.workflowInput).toBe('MASKED(start)')
    expect(maskRoute).toHaveBeenCalledTimes(1)
    expect(sentTexts()).toEqual(['a@b.com', 'hello', 'deep', 'world', 'start'])
  })

  it('scrubs all eligible strings when masking throws (no leak)', async () => {
    urlsMockFns.mockGetInternalApiBaseUrl.mockImplementationOnce(() => {
      throw new Error('no internal base url')
    })
    const payload = {
      traceSpans: [{ output: { text: 'secret@x.com' } }],
      finalOutput: 'another secret',
    }

    const result = await redactPIIFromExecution(payload, { entityTypes: [] })

    expect((result.traceSpans as any[])[0].output.text).toBe(REDACTION_FAILED_MARKER)
    expect(result.finalOutput).toBe(REDACTION_FAILED_MARKER)
  })

  it('scrubs only the strings of a request chunk that failed, masking the rest', async () => {
    // 2000 strings per request: the first chunk is rejected, the second is masked.
    const items = Array.from({ length: 2001 }, (_, i) => `item ${i}`)
    maskRoute.mockResolvedValueOnce(rejected())

    const result = await redactPIIFromExecution({ finalOutput: items }, { entityTypes: [] })

    const output = result.finalOutput as string[]
    expect(output.slice(0, 2000).every((value) => value === REDACTION_FAILED_MARKER)).toBe(true)
    expect(output[2000]).toBe('MASKED(item 2000)')
  })

  it('masks large strings too (never left unredacted)', async () => {
    const big = 'lorem ipsum '.repeat(17_000)
    const payload = { finalOutput: { big, small: 'pii' } }

    const result = await redactPIIFromExecution(payload, { entityTypes: [] })

    expect((result.finalOutput as any).big).toBe(`MASKED(${big})`)
    expect((result.finalOutput as any).small).toBe('MASKED(pii)')
    expect(sentTexts()).toEqual([big, 'pii'])
  })

  it('masks span error/errorMessage and top-level error, trigger, executionState, environment', async () => {
    const payload = {
      traceSpans: [{ blockId: 'b1', error: 'failed for bob@x.com', errorMessage: 'bad input z' }],
      error: 'run failed: a@b.com',
      completionFailure: 'cancelled by c@d.com',
      trigger: { type: 'webhook', data: { from: 'caller@x.com' } },
      executionState: { status: 'completed', note: 'state for e@f.com' },
      environment: { variables: { CONTACT: 'admin@x.com' } },
      correlation: { source: 'corr@x.com' },
    }

    const result = await redactPIIFromExecution(payload, { entityTypes: ['EMAIL_ADDRESS'] })

    const span = (result.traceSpans as any[])[0]
    expect(span.blockId).toBe('b1')
    expect(span.error).toBe('MASKED(failed for bob@x.com)')
    expect(span.errorMessage).toBe('MASKED(bad input z)')
    expect(result.error).toBe('MASKED(run failed: a@b.com)')
    expect(result.completionFailure).toBe('MASKED(cancelled by c@d.com)')
    expect((result.trigger as any).type).toBe('MASKED(webhook)')
    expect((result.trigger as any).data.from).toBe('MASKED(caller@x.com)')
    expect((result.executionState as any).note).toBe('MASKED(state for e@f.com)')
    expect((result.environment as any).variables.CONTACT).toBe('MASKED(admin@x.com)')
    expect((result.correlation as any).source).toBe('MASKED(corr@x.com)')
  })
})

/** Base64 of 48KB of non-text bytes, the shape a file body takes in a payload. */
const encodedFile = Buffer.from(
  Array.from({ length: 48 * 1024 }, (_, i) => (i * 7919 + 13) % 256)
).toString('base64')

describe('one execution log masked in two calls with a shared memo', () => {
  const output = { answer: 'Ada Lovelace', id: 'b1' }

  it('sends the second call only the strings the first did not', async () => {
    const maskMemo = new PiiMaskMemo()
    const options = { entityTypes: ['PERSON'], maskMemo }

    await redactPIIFromExecution({ traceSpans: [{ output }] }, options)
    const rest = await redactPIIFromExecution(
      { finalOutput: output, executionState: { blockStates: { b1: { output } }, note: 'new' } },
      options
    )

    expect(sentTexts()).toEqual(['Ada Lovelace', 'b1', 'new'])
    expect(rest.finalOutput).toEqual({ answer: 'MASKED(Ada Lovelace)', id: 'MASKED(b1)' })
  })

  it('masks again under a different policy', async () => {
    const maskMemo = new PiiMaskMemo()

    await redactPIIFromExecution({ finalOutput: output }, { entityTypes: ['PERSON'], maskMemo })
    await redactPIIFromExecution(
      { finalOutput: output },
      {
        entityTypes: ['PERSON'],
        customPatterns: [{ name: 'Id', regex: 'b\\d', replacement: 'ID' }],
        maskMemo,
      }
    )

    expect(sentTexts()).toEqual(['Ada Lovelace', 'b1', 'Ada Lovelace', 'b1'])
  })
})

describe('encoded binary content', () => {
  it('replaces encoded file bodies in a persisted log without sending them to Presidio', async () => {
    const payload = {
      traceSpans: [{ blockId: 'write', input: { content: encodedFile, name: 'Ada Lovelace' } }],
      workflowInput: { file: `data:application/pdf;base64,${encodedFile}` },
    }

    const result = await redactPIIFromExecution(payload, { entityTypes: ['PERSON'] })

    const [span] = result.traceSpans as { input: { content: string; name: string } }[]
    expect(span.input.content).toBe(BINARY_CONTENT_REDACTED_MARKER)
    expect((result.workflowInput as { file: string }).file).toBe(BINARY_CONTENT_REDACTED_MARKER)
    expect(span.input.name).toBe('MASKED(Ada Lovelace)')
    expect(sentTexts()).toEqual(['Ada Lovelace'])
  })

  it('keeps live data on the masking path, so no string skips redaction by its shape', async () => {
    const shapedLikeAFile = `${'Ab1_'.repeat(256)}123-45-6789`
    const value = { content: encodedFile, id: shapedLikeAFile }

    const result = await redactObjectStrings(value, { entityTypes: [], onFailure: 'throw' })

    expect(result).toEqual({ content: `MASKED(${encodedFile})`, id: `MASKED(${shapedLikeAFile})` })
    expect(sentTexts()).toEqual([encodedFile, shapedLikeAFile])
  })

  /** `encodedFile` wrapped at `width` columns, as MIME (76) and PEM (64) encoders emit it. */
  const wrapped = (width: number, newline: string) =>
    (encodedFile.match(new RegExp(`.{1,${width}}`, 'g')) ?? []).join(newline)

  it.each([
    ['with a trailing newline', `${encodedFile}\n`],
    ['wrapped at 76 columns', wrapped(76, '\n')],
    ['wrapped at 64 columns with CRLF', `${wrapped(64, '\r\n')}\r\n`],
    ['as a wrapped data URL', `data:application/pdf;base64,${wrapped(76, '\n')}`],
    ['as a data URL with an uppercase scheme', `DATA:application/pdf;base64,${encodedFile}`],
    [
      'as a data URL with long metadata',
      `data:application/pdf;name=${'quarterly-report-'.repeat(40)}.pdf;base64,${encodedFile}`,
    ],
  ])('replaces an encoded file body %s in a persisted log', async (_label, body) => {
    const result = await redactPIIFromExecution({ finalOutput: body }, { entityTypes: [] })

    expect(result.finalOutput).toBe(BINARY_CONTENT_REDACTED_MARKER)
    expect(sentTexts()).toEqual([])
  })

  it.each([
    ['a newline-separated list of usernames', 'AdaLovelace1815\n'.repeat(100)],
    ['a short base64 token', 'QWRhIExvdmVsYWNl'],
    ['a long space-separated sentence', 'Ada Lovelace wrote code in 1843 '.repeat(150)],
  ])('still masks %s in a persisted log, which is not an encoded file', async (_label, text) => {
    const result = await redactPIIFromExecution({ finalOutput: text }, { entityTypes: [] })

    expect(result.finalOutput).toBe(`MASKED(${text})`)
    expect(sentTexts()).toEqual([text])
  })
})

describe('mask priority', () => {
  it('masks the execution log as background work and live values as interactive work', async () => {
    await redactPIIFromExecution({ finalOutput: 'log' }, { entityTypes: [] })
    await redactObjectStrings({ text: 'live' }, { entityTypes: [] })

    expect(maskRoute.mock.calls.map(([, init]) => JSON.parse(init.body).priority)).toEqual([
      'background',
      'interactive',
    ])
  })
})

describe('redactObjectStrings', () => {
  it('throws PiiRedactionError on masking failure when onFailure is throw', async () => {
    maskRoute.mockResolvedValueOnce(rejected())
    await expect(
      redactObjectStrings({ text: 'a@b.com' }, { entityTypes: [], onFailure: 'throw' })
    ).rejects.toBeInstanceOf(PiiRedactionError)
  })

  it('scrubs (does not throw) by default on failure', async () => {
    maskRoute.mockResolvedValueOnce(rejected())
    const result = await redactObjectStrings({ text: 'a@b.com' }, { entityTypes: [] })
    expect(result).toEqual({ text: REDACTION_FAILED_MARKER })
  })
})

describe('transformStrings (via redactObjectStrings) leaves large-value refs intact', () => {
  it('does not recurse into / corrupt a large-value ref while masking siblings', async () => {
    const ref = {
      __simLargeValueRef: true,
      version: 1,
      id: 'lv_abcdef123456',
      kind: 'object',
      size: 9_000_000,
    }
    const result = (await redactObjectStrings(
      { name: 'bob', big: ref },
      { entityTypes: ['PERSON'] }
    )) as any
    expect(result.name).toBe('MASKED(bob)')
    // The ref is left byte-for-byte intact (its key/id are not masked).
    expect(result.big).toEqual(ref)
  })
})
