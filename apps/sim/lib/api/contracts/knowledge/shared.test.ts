/**
 * Tests for shared knowledge contract schemas
 */
import { describe, expect, it } from 'vitest'
import { knowledgeDocumentFileUrlSchema } from '@/lib/api/contracts/knowledge/shared'

describe('knowledgeDocumentFileUrlSchema', () => {
  it.each([
    ['absolute local path', '/etc/passwd'],
    ['relative path', './secrets.txt'],
    ['file:// scheme', 'file:///etc/passwd'],
    ['javascript scheme', 'javascript:alert(1)'],
    ['empty string', ''],
    ['whitespace prefix', ' https://example.com/x'],
  ])('rejects %s', (_label, value) => {
    const result = knowledgeDocumentFileUrlSchema.safeParse(value)
    expect(result.success).toBe(false)
  })
})
