import { describe, expect, it } from 'vitest'
import { validateRegex, validateRegexPattern } from '@/lib/guardrails/validate-regex'

describe('validateRegex', () => {
  it('runs a catastrophic pattern in linear time', () => {
    // Both the guardrail pattern and the text it checks are caller-influenced,
    // and this executes on the shared event loop. `a*a*b` against this input
    // measured 213s on JSC before the engine change.
    const start = Date.now()
    const result = validateRegex(`${'a'.repeat(10000)}!`, 'a*a*b')

    expect(Date.now() - start).toBeLessThan(2000)
    expect(result.passed).toBe(false)
  })

  it('fails closed on a short pattern that expands into a program too large to finish', () => {
    const result = validateRegex('a'.repeat(16_384), `${'a{0,1000}'.repeat(20)}[^a]`)
    expect(result.passed).toBe(false)
    expect(result.error).toContain('took too long')
  })

  it('fails closed on a pattern too long to compile', () => {
    const result = validateRegex('a', '[ab]'.repeat(5_000))
    expect(result.passed).toBe(false)
    expect(result.error).toContain('too long')
  })

  it('runs a word list over long text, however large its program', () => {
    const words = Array.from({ length: 1_000 }, (_, i) => `word${i}`).join('|')
    const text = `${'the quick brown fox '.repeat(5_000)}word7`
    expect(validateRegex(text, `\\b(?:${words})\\b`)).toEqual({ passed: true })
  })

  it('runs a length check, however large its program', () => {
    const upTo4000Characters = `^${'[\\s\\S]{0,1000}'.repeat(4)}$`
    expect(validateRegex('a'.repeat(500), upTo4000Characters)).toEqual({ passed: true })
  })

  it('reports syntax RE2 cannot evaluate rather than running it', () => {
    const result = validateRegex('anything', '(?=foo)bar')
    expect(result.passed).toBe(false)
    expect(result.error).toContain('lookahead')
  })

  it('reports invalid syntax distinctly from unsupported syntax', () => {
    const result = validateRegex('anything', '(')
    expect(result.passed).toBe(false)
    expect(result.error).toContain('Invalid regex pattern')
  })
})

describe('validateRegexPattern', () => {
  it.each([
    ['lookbehind', '(?<=id: )\\w+'],
    ['optional group', '(?:https?://)?example\\.com'],
    ['nested quantifier', '(a+)+$'],
  ])('accepts %s, which the removed safe-regex2 screen rejected', (_label, pattern) => {
    // These are valid Presidio patterns that could not be saved before. The
    // screen that blocked them caught no real ReDoS (it passes `a*a*b`), and
    // these run in Presidio rather than in this process.
    expect(validateRegexPattern(pattern)).toEqual({ valid: true })
  })
})
