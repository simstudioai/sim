import { describe, expect, it } from 'vitest'
import {
  v2CreatePermissionGroupBodySchema,
  v2UpdatePermissionGroupBodySchema,
} from '@/lib/api/contracts/v2/permission-groups'

describe('public permission group boundaries', () => {
  it('requires workspace scope for a new non-default group', () => {
    expect(v2CreatePermissionGroupBodySchema.safeParse({ name: 'Restricted' }).success).toBe(false)
    expect(
      v2CreatePermissionGroupBodySchema.safeParse({
        name: 'Restricted',
        workspaceIds: ['workspace-1'],
      }).success
    ).toBe(true)
  })

  it('rejects explicit workspace targets on a default group', () => {
    expect(
      v2CreatePermissionGroupBodySchema.safeParse({
        name: 'Default',
        isDefault: true,
        workspaceIds: ['workspace-1'],
      }).success
    ).toBe(false)
    expect(
      v2CreatePermissionGroupBodySchema.safeParse({ name: 'Default', isDefault: true }).success
    ).toBe(true)
  })

  it('preserves the difference between unrestricted and empty allowlists', () => {
    expect(
      v2UpdatePermissionGroupBodySchema.parse({ config: { allowedIntegrations: null } }).config
        ?.allowedIntegrations
    ).toBeNull()
    expect(
      v2UpdatePermissionGroupBodySchema.parse({ config: { allowedIntegrations: [] } }).config
        ?.allowedIntegrations
    ).toEqual([])
  })
})
