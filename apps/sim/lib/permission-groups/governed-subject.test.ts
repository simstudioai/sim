import { parsePrincipal, serializePrincipal } from '@sim/auth/principal'
import {
  createDelegatedPrincipal,
  createExecutorPrincipal,
  createSessionPrincipal,
  createWorkspaceApiKeyPrincipal,
} from '@sim/testing/factories/principal.factory'
import { describe, expect, it } from 'vitest'
import { principalHoldsGrants } from '@/lib/permission-groups/governed-subject'

const acting = createDelegatedPrincipal({ userIsActing: true })
const standIn = createDelegatedPrincipal({ userIsActing: false })

function runStartedBy(principal: Parameters<typeof serializePrincipal>[0]) {
  return createExecutorPrincipal({
    delegationContext: { kind: 'workflow_execution', workflowId: 'workflow-1', principal },
  })
}

describe('principalHoldsGrants', () => {
  it("counts a person's own session only for that person", () => {
    expect(principalHoldsGrants(createSessionPrincipal(), 'user-1')).toBe(true)
    expect(principalHoldsGrants(createSessionPrincipal(), 'user-2')).toBe(false)
  })

  it('counts a Copilot principal only for its own acting subject', () => {
    expect(principalHoldsGrants(acting, 'user-1')).toBe(true)
    expect(principalHoldsGrants(standIn, 'user-1')).toBe(false)
    expect(principalHoldsGrants(acting, 'user-2')).toBe(false)
  })

  it('keeps the acting bit through serialization and reads a principal without it as a stand-in', () => {
    expect(principalHoldsGrants(parsePrincipal(serializePrincipal(acting)), 'user-1')).toBe(true)
    expect(principalHoldsGrants(parsePrincipal(serializePrincipal(standIn)), 'user-1')).toBe(false)

    const { userIsActing: _dropped, ...legacy } = serializePrincipal(acting).principal as Record<
      string,
      unknown
    >
    expect(principalHoldsGrants(parsePrincipal({ version: 1, principal: legacy }), 'user-1')).toBe(
      false
    )
  })

  it('decides an executor principal by the principal that started its run', () => {
    expect(principalHoldsGrants(runStartedBy(acting), 'user-1')).toBe(true)
    expect(principalHoldsGrants(runStartedBy(createSessionPrincipal()), 'user-1')).toBe(true)
    expect(principalHoldsGrants(runStartedBy(standIn), 'user-1')).toBe(false)
    expect(principalHoldsGrants(runStartedBy(createWorkspaceApiKeyPrincipal()), 'user-1')).toBe(
      false
    )
    expect(principalHoldsGrants(createExecutorPrincipal(), 'user-1')).toBe(false)
  })

  it('holds none for a principal that is nobody acting', () => {
    expect(principalHoldsGrants(createWorkspaceApiKeyPrincipal(), 'user-1')).toBe(false)
    expect(principalHoldsGrants(undefined, 'user-1')).toBe(false)
  })
})
