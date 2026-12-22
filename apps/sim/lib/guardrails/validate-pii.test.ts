import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_PII_VALIDATION_DETECTED_ENTITIES,
  MAX_PII_VALIDATION_RESPONSE_BYTES,
} from '@/lib/guardrails/pii-limits'
import { maskPIIBatch, validatePII } from '@/lib/guardrails/validate-pii'

interface Span {
  entity_type: string
  start: number
  end: number
  score: number
}

/**
 * Mimic the Presidio anonymizer's default `replace`: each span → `<ENTITY_TYPE>`. Spans index code
 * points, as they do in Python.
 */
function applyReplace(text: string, results: Span[]): string {
  const characters = Array.from(text)
  for (const s of [...results].sort((a, b) => b.start - a.start)) {
    characters.splice(s.start, s.end - s.start, `<${s.entity_type}>`)
  }
  return characters.join('')
}

/** Analyzer mock: flags `a@b.com` as EMAIL_ADDRESS when that entity is in scope. */
function emailSpans(text: string, entities: string[] | undefined): Span[] {
  if (entities && !entities.includes('EMAIL_ADDRESS')) return []
  const idx = text.indexOf('a@b.com')
  if (idx === -1) return []
  const start = Array.from(text.slice(0, idx)).length
  return [{ entity_type: 'EMAIL_ADDRESS', start, end: start + 7, score: 0.9 }]
}

/** False for a string with an unpaired surrogate: it has no UTF-8 encoding to round-trip. */
function encodesAsUtf8(text: string): boolean {
  return Buffer.from(text, 'utf8').toString('utf8') === text
}

describe('validate-pii (Presidio service)', () => {
  let analyzeBodies: Array<{ text: string; language: string; entities?: string[] }>
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    analyzeBodies = []
    fetchMock = vi.fn(async (url: string, init: { body: string }) => {
      const body = JSON.parse(init.body)
      // Presidio analyzes such text, then fails encoding the response that echoes it.
      const sentTexts: string[] = body.texts ?? (body.text === undefined ? [] : [body.text])
      if (!sentTexts.every(encodesAsUtf8)) {
        return new Response('Internal Server Error', { status: 500 })
      }
      if (url.includes('/redact_batch')) {
        for (const text of body.texts as string[]) {
          analyzeBodies.push({ text, language: body.language, entities: body.entities })
        }
        const texts = (body.texts as string[]).map((t) =>
          applyReplace(t, emailSpans(t, body.entities))
        )
        return new Response(JSON.stringify({ texts }), { status: 200 })
      }
      if (url.includes('/analyze_batch')) {
        for (const text of body.texts as string[]) {
          analyzeBodies.push({ text, language: body.language, entities: body.entities })
        }
        const spans = (body.texts as string[]).map((t) => emailSpans(t, body.entities))
        return new Response(JSON.stringify(spans), { status: 200 })
      }
      if (url.includes('/anonymize_batch')) {
        const texts = (body.items as Array<{ text: string; analyzer_results: Span[] }>).map((i) =>
          applyReplace(i.text, i.analyzer_results)
        )
        return new Response(JSON.stringify({ texts }), { status: 200 })
      }
      if (url.includes('/analyze')) {
        analyzeBodies.push({ text: body.text, language: body.language, entities: body.entities })
        return new Response(JSON.stringify(emailSpans(body.text, body.entities)), { status: 200 })
      }
      // /anonymize
      return new Response(
        JSON.stringify({ text: applyReplace(body.text, body.analyzer_results) }),
        {
          status: 200,
        }
      )
    })
    vi.stubGlobal('fetch', fetchMock)
  })

  describe('maskPIIBatch', () => {
    it('masks detected entities, preserving input order', async () => {
      const out = await maskPIIBatch(['email a@b.com', 'nothing here'], [])
      expect(out[0]).toBe('email <EMAIL_ADDRESS>')
      expect(out[1]).toBe('nothing here')
    })

    it('masks a batch holding half an emoji instead of failing the whole chunk', async () => {
      const halfEmoji = '😀'.slice(0, 1)

      const out = await maskPIIBatch([`cut ${halfEmoji} a@b.com`, 'whole 😀'], [])

      expect(out).toEqual(['cut \uFFFD <EMAIL_ADDRESS>', 'whole 😀'])
    })

    it('throws on a service failure so the caller can scrub', async () => {
      fetchMock.mockResolvedValueOnce(new Response('boom', { status: 500 }))
      await expect(maskPIIBatch(['email a@b.com'], [])).rejects.toThrow(
        /Presidio redact_batch failed/
      )
    })

    // Runs last: a 404 permanently flips the module's combined-endpoint flag off.
    it('falls back to legacy analyze+anonymize when /redact_batch is absent (404)', async () => {
      fetchMock.mockImplementation(async (url: string, init: { body: string }) => {
        const body = JSON.parse(init.body)
        if (url.includes('/redact_batch')) return new Response('Not Found', { status: 404 })
        if (url.includes('/analyze_batch')) {
          const spans = (body.texts as string[]).map((t) => emailSpans(t, body.entities))
          return new Response(JSON.stringify(spans), { status: 200 })
        }
        // /anonymize_batch
        const texts = (body.items as Array<{ text: string; analyzer_results: Span[] }>).map((i) =>
          applyReplace(i.text, i.analyzer_results)
        )
        return new Response(JSON.stringify({ texts }), { status: 200 })
      })

      const out = await maskPIIBatch(['email a@b.com', 'clean'], [])
      expect(out).toEqual(['email <EMAIL_ADDRESS>', 'clean'])
    })
  })

  describe('validatePII', () => {
    it('forwards cancellation to Presidio and does not reshape it into a verdict', async () => {
      const controller = new AbortController()
      fetchMock.mockImplementationOnce(async (_url: string, init: RequestInit) => {
        expect(init.signal).toBe(controller.signal)
        controller.abort(new DOMException('cancelled', 'AbortError'))
        throw controller.signal.reason
      })

      await expect(
        validatePII({
          text: 'claim',
          entityTypes: [],
          mode: 'block',
          requestId: 'cancelled-request',
          abortSignal: controller.signal,
        })
      ).rejects.toMatchObject({ name: 'AbortError' })
    })

    it('masks text holding half an emoji, keeping detected spans on the original', async () => {
      const text = `${'😀'.slice(0, 1)} mail a@b.com`

      const res = await validatePII({ text, entityTypes: [], mode: 'mask', requestId: 'half' })

      expect(res.passed).toBe(true)
      expect(res.maskedText).toBe('\uFFFD mail <EMAIL_ADDRESS>')
      expect(res.detectedEntities.map((e) => e.text)).toEqual(['a@b.com'])
    })

    it('reports the exact text and JavaScript positions of an entity after emoji', async () => {
      const text = '😀😀 mail a@b.com 😀'

      const res = await validatePII({ text, entityTypes: [], mode: 'mask', requestId: 'emoji' })

      expect(res.detectedEntities).toEqual([
        { type: 'EMAIL_ADDRESS', start: 10, end: 17, score: 0.9, text: 'a@b.com' },
      ])
      expect(res.maskedText).toBe('😀😀 mail <EMAIL_ADDRESS> 😀')
    })

    it('block mode fails with a summary when PII is detected', async () => {
      const res = await validatePII({
        text: 'reach me at a@b.com',
        entityTypes: [],
        mode: 'block',
        requestId: 'r1',
      })
      expect(res.passed).toBe(false)
      expect(res.error).toContain('EMAIL_ADDRESS')
      expect(res.detectedEntities).toHaveLength(1)
    })

    it('fails closed before materializing too many detected entities', async () => {
      const spans = Array.from({ length: MAX_PII_VALIDATION_DETECTED_ENTITIES + 1 }, () => ({
        entity_type: 'CUSTOM_0',
        start: 0,
        end: 1,
        score: 0.8,
      }))
      fetchMock.mockResolvedValueOnce(Response.json(spans))

      const res = await validatePII({
        text: 'claim',
        entityTypes: [],
        mode: 'block',
        requestId: 'entity-limit',
      })

      expect(res).toMatchObject({ passed: false, detectedEntities: [] })
      expect(res.error).toContain(
        `more than ${MAX_PII_VALIDATION_DETECTED_ENTITIES} detected entities`
      )
      expect(fetchMock).toHaveBeenCalledOnce()
    })

    it('fails closed before parsing an oversized anonymizer response', async () => {
      fetchMock
        .mockResolvedValueOnce(
          Response.json([{ entity_type: 'EMAIL_ADDRESS', start: 0, end: 1, score: 0.9 }])
        )
        .mockResolvedValueOnce(
          new Response('{"text":"masked"}', {
            headers: { 'content-length': String(MAX_PII_VALIDATION_RESPONSE_BYTES + 1) },
          })
        )

      const res = await validatePII({
        text: 'a',
        entityTypes: [],
        mode: 'mask',
        requestId: 'output-limit',
      })

      expect(res).toMatchObject({ passed: false, detectedEntities: [] })
      expect(res.error).toContain('PII anonymizer response exceeds maximum size')
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    it('fails closed before materializing oversized detected-entity text', async () => {
      const text = 'x'.repeat(6_000)
      const spans = Array.from({ length: 2_000 }, () => ({
        entity_type: 'CUSTOM_0',
        start: 0,
        end: text.length,
        score: 0.8,
      }))
      fetchMock.mockResolvedValueOnce(Response.json(spans))

      const res = await validatePII({
        text,
        entityTypes: [],
        mode: 'block',
        requestId: 'entity-byte-limit',
      })

      expect(res).toMatchObject({ passed: false, detectedEntities: [] })
      expect(res.error).toContain('detected entities exceed the validation response size limit')
      expect(fetchMock).toHaveBeenCalledOnce()
    })
  })
})

describe('maskPIIBatch with PII_SERVICE_CHUNK_CONCURRENCY set', () => {
  afterEach(() => {
    resetEnvMock()
    vi.resetModules()
  })

  it('masks when the deployment sets the service chunk concurrency (env values arrive as strings)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: { body: string }) => {
        const body = JSON.parse(init.body) as { texts: string[]; entities?: string[] }
        const texts = body.texts.map((t) => applyReplace(t, emailSpans(t, body.entities)))
        return new Response(JSON.stringify({ texts }), { status: 200 })
      })
    )
    setEnv({ PII_SERVICE_CHUNK_CONCURRENCY: '4' })
    vi.resetModules()
    const { maskPIIBatch: maskWithConfiguredConcurrency } =
      await import('@/lib/guardrails/validate-pii')

    const masked = await maskWithConfiguredConcurrency(['mail a@b.com'], ['EMAIL_ADDRESS'])

    expect(masked).toEqual(['mail <EMAIL_ADDRESS>'])
  })
})
