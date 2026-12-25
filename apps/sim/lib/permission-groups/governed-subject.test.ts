import {
  parsePrincipal,
  parsePrincipalFields,
  type Principal,
  serializePrincipalFields,
  type WorkflowExecutionPrincipal,
} from '@sim/auth/principal'
import {
  createDelegatedPrincipal,
  createExecutorPrincipal,
  createSessionPrincipal,
  createWorkspaceApiKeyPrincipal,
} from '@sim/testing/factories/principal.factory'
import { describe, expect, it } from 'vitest'
import { principalSubject, runSubject } from '@/lib/permission-groups/governed-subject'
import type { ExecutionContext } from '@/executor/types'

const acting = createDelegatedPrincipal({ userIsActing: true })
const standIn = createDelegatedPrincipal({ userIsActing: false })

function runStartedBy(principal: WorkflowExecutionPrincipal) {
  return createExecutorPrincipal({
    delegationContext: { kind: 'workflow_execution', workflowId: 'workflow-1', principal },
  })
}

/** Whether `principal` reads as `userId` acting. */
const isActing = (principal: Principal | undefined, userId: string) =>
  principalSubject(principal, userId).isActing

describe('principalSubject', () => {
  it("counts a person's own session only for that person", () => {
    expect(isActing(createSessionPrincipal(), 'user-1')).toBe(true)
    expect(isActing(createSessionPrincipal(), 'user-2')).toBe(false)
  })

  it('counts a Copilot principal only for its own acting subject', () => {
    expect(isActing(acting, 'user-1')).toBe(true)
    expect(isActing(standIn, 'user-1')).toBe(false)
    expect(isActing(acting, 'user-2')).toBe(false)
  })

  it('carries the acting bit beside the serialized principal, never inside it', () => {
    const written = serializePrincipalFields(acting)
    expect(written.principal.principal).not.toHaveProperty('userIsActing')
    expect(isActing(parsePrincipalFields(written), 'user-1')).toBe(true)
    expect(isActing(parsePrincipalFields(serializePrincipalFields(standIn)), 'user-1')).toBe(false)
    expect(isActing(parsePrincipal(written.principal), 'user-1')).toBe(false)
  })

  it('decides an executor principal by the principal that started its run', () => {
    expect(isActing(runStartedBy(acting), 'user-1')).toBe(true)
    expect(isActing(runStartedBy(createSessionPrincipal()), 'user-1')).toBe(true)
    expect(isActing(runStartedBy(standIn), 'user-1')).toBe(false)
    expect(isActing(runStartedBy(createWorkspaceApiKeyPrincipal()), 'user-1')).toBe(false)
    expect(isActing(createExecutorPrincipal(), 'user-1')).toBe(false)
  })

  it("decides an organization executor principal by its run's starting principal too", () => {
    const organizationRun = (principal: WorkflowExecutionPrincipal) =>
      ({
        kind: 'organization_delegated',
        serviceId: 'executor',
        organizationId: 'org-1',
        subjectUserId: 'user-1',
        delegationId: 'delegation-1',
        audience: 'sim:knowledge',
        issuedAt: new Date(),
        expiresAt: new Date(Date.now() + 60_000),
        resourceScope: { workflowId: 'workflow-1', workspaceId: 'workspace-1' },
        delegationContext: { kind: 'workflow_execution', workflowId: 'workflow-1', principal },
      }) as const
    expect(isActing(organizationRun(createSessionPrincipal()), 'user-1')).toBe(true)
    expect(isActing(organizationRun(createWorkspaceApiKeyPrincipal()), 'user-1')).toBe(false)
  })

  it('holds none for a principal that is nobody acting', () => {
    expect(isActing(createWorkspaceApiKeyPrincipal(), 'user-1')).toBe(false)
    expect(isActing(undefined, 'user-1')).toBe(false)
  })
})

describe('runSubject', () => {
  /** A table cell run: the table's system principal, gated on the subject its write stamped. */
  const cellRun = (capabilityGovernedHoldsGrants?: boolean) => {
    const context: Partial<ExecutionContext> = {
      principal: { kind: 'system', serviceId: 'table', workspaceId: 'w', workflowId: 'wf' },
      metadata: {
        duration: 0,
        capabilityGovernedUserId: 'user-1',
        ...(capabilityGovernedHoldsGrants === undefined ? {} : { capabilityGovernedHoldsGrants }),
      },
    }
    return context as ExecutionContext
  }

  it('counts a declared subject only when the write that stamped it held their grants', () => {
    expect(runSubject('billed-account', cellRun(true))).toMatchObject({
      userId: 'user-1',
      isActing: true,
    })
    expect(runSubject('billed-account', cellRun(false))).toMatchObject({
      userId: 'user-1',
      isActing: false,
    })
    expect(runSubject('billed-account', cellRun())).toMatchObject({
      userId: 'user-1',
      isActing: false,
    })
  })
})
