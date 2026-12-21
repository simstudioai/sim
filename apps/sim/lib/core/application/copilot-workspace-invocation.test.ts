import { describe, expect, it } from 'vitest'
import {
  bindCopilotWorkspaceOperation,
  copilotInvocationSecretAuthority,
  markCopilotWorkspaceInvocation,
} from '@/lib/core/application/copilot-workspace-invocation'
import { MANAGED_MCP_DELEGATION_AUDIENCE } from '@/lib/credentials/application/authorization'
import { createCopilotChatPrincipal } from '@/lib/mothership/auth/application-delegation'
import { NO_SECRET_AUTHORITY } from '@/lib/mothership/secret-mount-policy'
import { tableDelegationPolicy } from '@/lib/table/application/authorization'

const context = {
  workspaceId: 'workspace',
  workspaceOrganizationId: null,
  allowPersonalApiKeys: false,
  billedAccountUserId: 'actor',
  tableId: 'table',
}
function principal(tableId?: string) {
  return createCopilotChatPrincipal(
    { userIsActing: true, userId: 'actor', workspaceId: 'workspace', chatId: 'chat' },
    tableDelegationPolicy.audience,
    tableId ? { tableId } : undefined
  )
}
describe('private table workspace invocation', () => {
  it('admits only the in-process workspace grant and loses it on copying/recovery', () => {
    const caller = principal()
    expect(tableDelegationPolicy.isWithinScope(caller, context)).toBe(false)
    markCopilotWorkspaceInvocation(caller, NO_SECRET_AUTHORITY)
    expect(tableDelegationPolicy.isWithinScope(caller, context)).toBe(true)
    expect(tableDelegationPolicy.isWithinScope({ ...caller }, context)).toBe(false)
  })
  it('never overrides a narrower table grant or a different workspace', () => {
    const caller = principal('other')
    markCopilotWorkspaceInvocation(caller, NO_SECRET_AUTHORITY)
    expect(tableDelegationPolicy.isWithinScope(caller, context)).toBe(false)
    const broad = principal()
    markCopilotWorkspaceInvocation(broad, NO_SECRET_AUTHORITY)
    expect(tableDelegationPolicy.isWithinScope(broad, { ...context, workspaceId: 'other' })).toBe(
      false
    )
  })
  it('keeps unbranded exact-table access and refuses expired admission', () => {
    expect(tableDelegationPolicy.isWithinScope(principal('table'), context)).toBe(true)
    expect(() =>
      markCopilotWorkspaceInvocation(
        { ...principal(), expiresAt: new Date(0) },
        NO_SECRET_AUTHORITY
      )
    ).toThrow(/current/)
    expect(() =>
      markCopilotWorkspaceInvocation({ ...principal(), serviceId: 'executor' }, NO_SECRET_AUTHORITY)
    ).toThrow(/current/)
  })
})
describe('nested workspace operation binding', () => {
  it("keeps the run's secret authority on a nested operation", () => {
    const caller = createCopilotChatPrincipal(
      { userIsActing: true, userId: 'actor', workspaceId: 'workspace', chatId: 'chat' },
      'sim:selectors'
    )
    const authority = {
      secretActorUserId: 'actor',
      userIsActing: true,
      secretMountPolicy: { secretScope: 'selected' as const, mountedSecrets: ['MOUNTED'] },
    }
    markCopilotWorkspaceInvocation(caller, authority)
    const nested = bindCopilotWorkspaceOperation(caller, 'workspace', ['sim:selectors'], {
      delegationAudience: MANAGED_MCP_DELEGATION_AUDIENCE,
    })
    expect(copilotInvocationSecretAuthority(nested)).toEqual(authority)
  })

  it('never moves a grant already narrowed to one resource onto another', () => {
    const caller = createCopilotChatPrincipal(
      { userIsActing: true, userId: 'actor', workspaceId: 'workspace', chatId: 'chat' },
      'sim:selectors',
      { credentialId: 'mcp-cg-granted' }
    )
    markCopilotWorkspaceInvocation(caller, NO_SECRET_AUTHORITY)
    expect(() =>
      bindCopilotWorkspaceOperation(
        caller,
        'workspace',
        ['sim:selectors'],
        { delegationAudience: MANAGED_MCP_DELEGATION_AUDIENCE },
        { credentialId: 'mcp-cg-other' }
      )
    ).toThrow(/resource scope/)
  })
})
