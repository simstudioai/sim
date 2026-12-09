import { describe, expect, it } from 'vitest'
import { detectCodingAgent } from './coding-agent'

describe('detectCodingAgent', () => {
  it('ignores a declared name that is not a well-formed token', () => {
    expect(detectCodingAgent({ AI_AGENT: 'not a token', CLAUDECODE: '1' })).toBe('claude-code')
    expect(detectCodingAgent({ AI_AGENT: 'x'.repeat(65) })).toBeUndefined()
  })
})
