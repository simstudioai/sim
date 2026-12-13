import { describe, expect, it } from 'vitest'
import { parseLsofCwd } from '@/main/terminal/process-cwd'

describe('parseLsofCwd', () => {
  it('keeps paths containing spaces intact', () => {
    expect(parseLsofCwd('p1\nfcwd\nn/Users/me/My Code/app\n')).toBe('/Users/me/My Code/app')
  })
})
