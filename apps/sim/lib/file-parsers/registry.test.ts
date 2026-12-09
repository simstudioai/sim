/**
 * Exercises the **real** parser registry — no mocks. `index.test.ts` stubs the
 * `@/lib/file-parsers` module itself, so it validates its own fake routing table
 * rather than the registry; nothing covered the real one.
 *
 * That gap is how a latent failure survived: the registry used to load each parser
 * with `require()` inside a `try/catch` that only logged, so wherever those calls
 * failed the registry came back **empty** and every format reported
 * `Unsupported file type` — with an empty "Supported types are:" list as the only
 * clue. Static imports plus this file make that state impossible to reach quietly.
 */
import { describe, expect, it } from 'vitest'
import { isSupportedFileType, parseBuffer } from '@/lib/file-parsers'

describe('file parser registry', () => {
  it('resolves extensions case-insensitively', () => {
    expect(isSupportedFileType('DOCX')).toBe(true)
    expect(isSupportedFileType('OdT')).toBe(true)
  })

  /**
   * The extension is caller-supplied and reaches the registry as a lookup key. A
   * plain object would resolve inherited keys, so `PARSERS['constructor']` handed
   * back `Object` — truthy, with no parse methods — and routing fell through to
   * "does not support buffer parsing" (or a `TypeError` in `parseFile`) instead of
   * rejecting the extension. A `Map` has no prototype chain to walk.
   */
  it.each(['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__'])(
    'treats the inherited key %s as an unsupported extension',
    async (extension) => {
      expect(isSupportedFileType(extension)).toBe(false)
      await expect(parseBuffer(Buffer.from('x'), extension)).rejects.toThrow(
        /Unsupported file type/
      )
    }
  )
})
