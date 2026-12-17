/**
 * @vitest-environment node
 */

import { sealingKeyId } from '@sim/security/encryption'
import { databaseMockFns } from '@sim/testing/mocks/database.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockPostgres } = vi.hoisted(() => ({ mockPostgres: vi.fn() }))

vi.mock('postgres', () => ({ default: mockPostgres }))
/** The passes derive each sealed column's context from the real column definitions. */
vi.unmock('@sim/db/schema')

import { runSealWorkflowSecrets } from '@/background/seal-workflow-secrets'

const ENCRYPTION_KEY = 'cd'.repeat(32)
const WORKER_KEY_ID = sealingKeyId(Buffer.from(ENCRYPTION_KEY, 'hex'))

describe('runSealWorkflowSecrets', () => {
  beforeEach(() => {
    vi.stubEnv('ENCRYPTION_KEY', ENCRYPTION_KEY)
    databaseMockFns.mockResolveDbUrl.mockReturnValue('postgresql://fixture/sim')
    mockPostgres.mockReset()
  })

  it('refuses a full run before connecting when any pass would be refused, not after earlier passes wrote', async () => {
    vi.stubEnv('ENCRYPT_ACCOUNT_TOKENS', 'false')

    await expect(
      runSealWorkflowSecrets({
        target: 'all',
        mode: 'seal',
        dryRun: false,
        expectedKeyId: WORKER_KEY_ID,
        acknowledgeReadersDeployed: 'sealed-readers-deployed',
      })
    ).rejects.toThrow('Refusing to seal id_tokens_and_inbox_secrets')
    expect(mockPostgres).not.toHaveBeenCalled()
  })
})
