import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CleanupJobPayload } from '@/lib/billing/cleanup-dispatcher'

vi.mock('@sim/audit', () => auditMock)

import { withRetentionAudit } from '@/lib/cleanup/audit'

const enterprise: CleanupJobPayload = {
  plan: 'enterprise',
  workspaceIds: ['workspace-1'],
  retentionHours: 24,
  label: 'enterprise/workspace-1',
}

describe('withRetentionAudit', () => {
  beforeEach(() => {
    auditMockFns.mockRecordAuditOnce.mockClear()
  })

  it('records what was already deleted when the run fails partway', async () => {
    await expect(
      withRetentionAudit(enterprise, async (tally) => {
        tally('chats', 2)
        tally('chats', 3)
        throw new Error('database unavailable')
      })
    ).rejects.toThrow('database unavailable')
    expect(auditMockFns.mockRecordAuditOnce).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      expect.objectContaining({
        action: 'data_retention.applied',
        workspaceId: 'workspace-1',
        metadata: expect.objectContaining({ deleted: { chats: 5 } }),
      })
    )
  })

  it('records nothing for a run that deleted nothing or spans several organizations', async () => {
    await withRetentionAudit(enterprise, async (tally) => tally('chats', 0))
    await withRetentionAudit(
      { ...enterprise, plan: 'team', workspaceIds: ['workspace-1', 'workspace-2'] },
      async (tally) => tally('chats', 4)
    )
    expect(auditMockFns.mockRecordAuditOnce).not.toHaveBeenCalled()
  })

  it('does not fail the cleanup when the entry cannot be written', async () => {
    auditMockFns.mockRecordAuditOnce.mockRejectedValueOnce(new Error('insert failed'))
    await expect(
      withRetentionAudit(enterprise, async (tally) => tally('chats', 1))
    ).resolves.toBeUndefined()
  })
})
