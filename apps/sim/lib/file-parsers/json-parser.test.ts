import { describe, expect, it, vi } from 'vitest'
import { parseJSONBuffer, parseJSONLBuffer } from '@/lib/file-parsers/json-parser'

describe('JSON parser complexity limits', () => {
  it('rejects excessive nesting before serializing the parsed value', async () => {
    const content = `${'['.repeat(501)}0${']'.repeat(501)}`
    const stringify = vi.spyOn(JSON, 'stringify')

    await expect(parseJSONBuffer(Buffer.from(content))).rejects.toMatchObject({
      code: 'complexity_limit',
    })
    expect(stringify).not.toHaveBeenCalled()
  })

  it('validates every JSONL item before serializing the aggregate', async () => {
    const nested = `${'['.repeat(501)}0${']'.repeat(501)}`
    const stringify = vi.spyOn(JSON, 'stringify')

    await expect(parseJSONLBuffer(Buffer.from(`{}\n${nested}`))).rejects.toMatchObject({
      code: 'complexity_limit',
    })
    expect(stringify).not.toHaveBeenCalled()
  })

  /**
   * Text extraction errors reach Chat as the read's error, and egress redaction recognizes only
   * whole secrets, so a message quoting all or part of a secret from the file would carry it. The
   * logger records a cause's message too, so the whole chain is checked.
   */
  const SECRET = 'sk_live_FIXTURE_0123456789abcdefghij'

  function errorChainText(error: unknown): string {
    const messages: string[] = []
    for (let current = error; current instanceof Error; current = current.cause) {
      messages.push(current.message)
    }
    return messages.join('\n')
  }

  it.each([
    ['JSON', parseJSONBuffer, `{"config": {"key": ${SECRET}${'x'.repeat(200)}}}`],
    ['JSONL', parseJSONLBuffer, `{"ok": true}\n{"key": "${'x'.repeat(80)}${SECRET}`],
  ] as const)(
    'names where invalid %s fails without quoting the file',
    async (_kind, parse, text) => {
      const error = await parse(Buffer.from(text)).catch((caught: unknown) => caught)
      expect(error).toMatchObject({ code: 'invalid_format' })
      expect(errorChainText(error)).not.toContain('sk_l')
      expect(errorChainText(error)).not.toContain('xxxx')
    }
  )

  /** Vitest runs on Node, but production runs on Bun, whose JavaScriptCore quotes the whole token. */
  it.each([
    ['JSON', parseJSONBuffer, `{"key": ${SECRET}}`],
    ['JSONL', parseJSONLBuffer, `{"key": ${SECRET}}`],
  ] as const)('drops the token Bun quotes when invalid %s fails', async (_kind, parse, text) => {
    vi.spyOn(JSON, 'parse').mockImplementationOnce(() => {
      throw new SyntaxError(`JSON Parse error: Unexpected identifier "${SECRET}"`)
    })
    const error = await parse(Buffer.from(text)).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: 'invalid_format' })
    expect(errorChainText(error)).toContain('Unexpected identifier')
    expect(errorChainText(error)).not.toContain('sk_l')
  })
})
