import { db } from '@sim/db'
import { describe, expect, it, vi } from 'vitest'
import {
  checkWorkspaceAccess,
  getUserEntityPermissions,
  getWorkspaceWithOwner,
  hasWorkspaceAdminAccess,
} from '@/lib/workspaces/permissions/utils'

const mockDb = db as any
type PermissionType = 'admin' | 'write' | 'read'

function createMockChain(finalResult: any) {
  const chain: any = {}

  chain.then = vi.fn().mockImplementation((resolve: any) => resolve(finalResult))
  chain.select = vi.fn().mockReturnValue(chain)
  chain.from = vi.fn().mockReturnValue(chain)
  chain.where = vi.fn().mockReturnValue(chain)
  chain.limit = vi.fn().mockReturnValue(chain)
  chain.innerJoin = vi.fn().mockReturnValue(chain)
  chain.leftJoin = vi.fn().mockReturnValue(chain)
  chain.orderBy = vi.fn().mockReturnValue(chain)

  return chain
}

describe('Permission Utils', () => {
  describe('getUserEntityPermissions', () => {
    it('should return null when user has no permissions', async () => {
      const chain = createMockChain([])
      mockDb.select.mockReturnValue(chain)

      const result = await getUserEntityPermissions('user123', 'workspace', 'workspace456')

      expect(result).toBeNull()
    })

    it('should prioritize admin over other permissions', async () => {
      const mockResults = [
        { permissionType: 'write' as PermissionType },
        { permissionType: 'admin' as PermissionType },
        { permissionType: 'read' as PermissionType },
      ]
      const chain = createMockChain(mockResults)
      mockDb.select.mockReturnValue(chain)

      const result = await getUserEntityPermissions('user999', 'workflow', 'workflow999')

      expect(result).toBe('admin')
    })
  })

  describe('hasWorkspaceAdminAccess', () => {
    it('should return false when user has no admin access', async () => {
      let callCount = 0
      mockDb.select.mockImplementation(() => {
        callCount++
        if (callCount === 1) {
          return createMockChain([{ ownerId: 'other-user' }])
        }
        return createMockChain([])
      })

      const result = await hasWorkspaceAdminAccess('user123', 'workspace456')

      expect(result).toBe(false)
    })
  })

  describe('getWorkspaceWithOwner', () => {
    /**
     * Archived visibility is applied in JS, not SQL, so the read can be shared by the
     * gates that disagree about it. That makes these two the boundary worth pinning:
     * if the filter ever stops matching the old `archived_at IS NULL` predicate, archived
     * workspaces silently become visible to callers that asked not to see them.
     */
    it.concurrent('should hide an archived workspace by default', async () => {
      const chain = createMockChain([
        { id: 'workspace123', ownerId: 'owner456', archivedAt: new Date('2026-01-01') },
      ])
      mockDb.select.mockReturnValue(chain)

      const result = await getWorkspaceWithOwner('workspace123')

      expect(result).toBeNull()
    })

    it.concurrent('should return an archived workspace when asked to include them', async () => {
      const archivedAt = new Date('2026-01-01')
      const chain = createMockChain([{ id: 'workspace123', ownerId: 'owner456', archivedAt }])
      mockDb.select.mockReturnValue(chain)

      const result = await getWorkspaceWithOwner('workspace123', { includeArchived: true })

      expect(result).toEqual({ id: 'workspace123', ownerId: 'owner456', archivedAt })
    })
  })

  describe('checkWorkspaceAccess', () => {
    it('should return hasAccess=false when user has no permissions', async () => {
      let callCount = 0
      mockDb.select.mockImplementation(() => {
        callCount++
        if (callCount === 1) {
          return createMockChain([{ id: 'workspace123', ownerId: 'other-user' }])
        }
        return createMockChain([]) // No permissions
      })

      const result = await checkWorkspaceAccess('workspace123', 'user123')

      expect(result.exists).toBe(true)
      expect(result.hasAccess).toBe(false)
      expect(result.canWrite).toBe(false)
    })

    it('should return canWrite=false when user has read permission', async () => {
      let callCount = 0
      mockDb.select.mockImplementation(() => {
        callCount++
        if (callCount === 1) {
          return createMockChain([{ id: 'workspace123', ownerId: 'other-user' }])
        }
        return createMockChain([{ permissionType: 'read' }])
      })

      const result = await checkWorkspaceAccess('workspace123', 'user123')

      expect(result.exists).toBe(true)
      expect(result.hasAccess).toBe(true)
      expect(result.canWrite).toBe(false)
    })
  })

  describe('organization admin inheritance', () => {
    function mockSelectSequence(results: any[][]) {
      let index = 0
      mockDb.select.mockImplementation(() => createMockChain(results[index++] ?? []))
    }

    it('checkWorkspaceAccess grants admin to org admins without an explicit row', async () => {
      mockSelectSequence([
        [{ id: 'ws', ownerId: 'other-user', organizationId: 'org-1' }],
        [],
        [{ role: 'admin' }],
      ])

      const result = await checkWorkspaceAccess('ws', 'org-admin-user')

      expect(result.hasAccess).toBe(true)
      expect(result.canWrite).toBe(true)
      expect(result.canAdmin).toBe(true)
    })

    it('does not elevate a plain org member', async () => {
      mockSelectSequence([
        [{ id: 'ws', ownerId: 'other-user', organizationId: 'org-1' }],
        [],
        [{ role: 'member' }],
      ])

      const result = await checkWorkspaceAccess('ws', 'org-member-user')

      expect(result.hasAccess).toBe(false)
      expect(result.canAdmin).toBe(false)
    })

    it('does not elevate org admins on a workspace with no organization', async () => {
      mockSelectSequence([[{ id: 'ws', ownerId: 'other-user', organizationId: null }], []])

      const result = await checkWorkspaceAccess('ws', 'some-user')

      expect(result.hasAccess).toBe(false)
    })
  })
})
