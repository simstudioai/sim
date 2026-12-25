import { describe, expect, it } from 'vitest'
import { validatePath } from './check-icon-paths'

describe('check-icon-paths validatePath', () => {
  it('accepts the compact forms the SVG grammar allows', () => {
    expect(validatePath('M.5.5l1-2h3v4z')).toBeNull()
    expect(validatePath('M10 10a5 5 0 001.39 2.5c1e-3 1 2 3 4 5Z')).toBeNull()
  })

  it('rejects a dropped operand, a bad arc flag and mangled cubic operands', () => {
    expect(validatePath('M0 0L10')).not.toBeNull()
    expect(validatePath('M0 0a5 5 0 2 1 10 10')).not.toBeNull()
    expect(validatePath('M0 0c00,00,00')).not.toBeNull()
  })
})
