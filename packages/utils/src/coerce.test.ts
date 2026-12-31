import { describe, expect, it } from 'vitest'
import { isFalsyEnv, isTruthyEnv } from './coerce'

describe('environment flag values', () => {
  it.each(['true', 'TRUE', '1', 'yes', 'On', ' true '])('reads %j as on', (value) => {
    expect(isTruthyEnv(value)).toBe(true)
    expect(isFalsyEnv(value)).toBe(false)
  })

  it.each(['false', 'FALSE', '0', 'no', 'Off', ' false '])('reads %j as off', (value) => {
    expect(isFalsyEnv(value)).toBe(true)
    expect(isTruthyEnv(value)).toBe(false)
  })

  it.each([undefined, '', '  ', 'enabled', '2'])('reads %j as neither', (value) => {
    expect(isTruthyEnv(value)).toBe(false)
    expect(isFalsyEnv(value)).toBe(false)
  })
})
