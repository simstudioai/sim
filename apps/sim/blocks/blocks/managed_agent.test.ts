import { describe, expect, it } from 'vitest'
import { ManagedAgentBlock } from '@/blocks/blocks/managed_agent'

const selectTool = (params: Record<string, unknown>) =>
  ManagedAgentBlock.tools.config?.tool?.(params as never)

/**
 * The block gained an operation selector after it shipped. Blocks saved before
 * that have NO stored `operation` value, so these tests pin the promise that
 * they keep behaving — and looking — exactly as they did.
 */
describe('Managed Agent block — legacy blocks without a stored operation', () => {
  const legacyValues = {
    credential: 'cred-1',
    agent: 'agent_1',
    environment: 'env_1',
    environmentType: 'cloud',
    userMessage: 'do the thing',
  }

  it('resolves to the run-session tool', () => {
    expect(selectTool(legacyValues)).toBe('managed_agent_run_session')
  })
})
