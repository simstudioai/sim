/** @vitest-environment node */
import { inputValidationMock } from '@sim/testing/mocks/input-validation.mock'
import { describe, expect, it, vi } from 'vitest'
import { defineOracleEpmRouteSpace, type OracleEpmRouteSpace } from '@/lib/internal/oracle-epm'
import { getOracleEpmRouteSpace } from '@/lib/internal/oracle-epm/route-space'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)

describe('defineOracleEpmRouteSpace', () => {
  it.each([
    { context: [], allowedVersions: ['v1'] },
    { context: ['../admin'], allowedVersions: ['v1'] },
    { context: ['rest'], allowedVersions: ['v1', 'v1'] },
    { context: ['rest'], allowedVersions: ['v/1'] },
  ])('rejects invalid static declarations', (declaration) => {
    expect(() => defineOracleEpmRouteSpace(declaration)).toThrow()
  })

  it('rejects forged route spaces', () => {
    expect(() => getOracleEpmRouteSpace({} as OracleEpmRouteSpace)).toThrow(
      'not a valid declaration'
    )
  })
})
