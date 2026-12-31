import { describe, expect, it } from 'vitest'
import { formatV2AuditLogEntry } from '@/app/api/v2/audit-logs/format'

describe('formatV2AuditLogEntry', () => {
  it('removes internal folder identifiers recursively from the public projection', () => {
    const formatted = formatV2AuditLogEntry({
      id: 'audit-1',
      workspaceId: 'workspace-1',
      actorId: 'user-1',
      actorName: 'Teddy',
      actorEmail: 'teddy@example.com',
      action: 'folder.moved',
      resourceType: 'folder',
      resourceId: 'internal-folder-id',
      resourceName: 'Reports',
      description: 'Moved Reports',
      metadata: {
        folderId: 'internal-folder-id',
        targetFolderId: 'internal-target-id',
        nested: { tableImportFolderId: 'internal-import-id', path: '/Reports' },
      },
      ipAddress: '203.0.113.10',
      userAgent: 'Mozilla/5.0',
      surface: 'web',
      createdAt: new Date('2024-01-01T00:00:00Z'),
    })

    expect(formatted.resourceId).toBeNull()
    expect(formatted.actorEmail).toBe('teddy@example.com')
    expect(formatted.metadata).toEqual({ nested: { path: '/Reports' } })
  })
})
