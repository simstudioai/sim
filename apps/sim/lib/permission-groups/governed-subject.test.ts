import {
  parsePrincipal,
  parsePrincipalFields,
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
import {
  governedSubjectHoldsGrants,
  principalHoldsGrants,
} from '@/lib/permission-groups/governed-subject'
import type { ExecutionContext } from '@/executor/types'

const acting = createDelegatedPrincipal({ userIsActing: true })
const standIn = createDelegatedPrincipal({ userIsActing: false })

function runStartedBy(principal: WorkflowExecutionPrincipal) {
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

  it('carries the acting bit beside the serialized principal, never inside it', () => {
    const written = serializePrincipalFields(acting)
    expect(written.principal.principal).not.toHaveProperty('userIsActing')
    expect(principalHoldsGrants(parsePrincipalFields(written), 'user-1')).toBe(true)
    expect(
      principalHoldsGrants(parsePrincipalFields(serializePrincipalFields(standIn)), 'user-1')
    ).toBe(false)
    expect(principalHoldsGrants(parsePrincipal(written.principal), 'user-1')).toBe(false)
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
    expect(principalHoldsGrants(organizationRun(createSessionPrincipal()), 'user-1')).toBe(true)
    expect(principalHoldsGrants(organizationRun(createWorkspaceApiKeyPrincipal()), 'user-1')).toBe(
      false
    )
  })

  it('counts the realtime relay as the person whose socket it carries', () => {
    const relay = {
      kind: 'resource_delegated',
      serviceId: 'realtime',
      subjectUserId: 'user-1',
      delegationId: 'delegation-1',
      audience: 'sim:project-files',
      issuedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
      scope: { kind: 'entity', entityType: 'project', entityId: 'project-1', fileId: 'file-1' },
      invocation: { kind: 'realtime', connectionId: 'socket-1' },
    } as const
    expect(principalHoldsGrants(relay, 'user-1')).toBe(true)
    expect(principalHoldsGrants(relay, 'user-2')).toBe(false)
  })

  it('holds none for a principal that is nobody acting', () => {
    expect(principalHoldsGrants(createWorkspaceApiKeyPrincipal(), 'user-1')).toBe(false)
    expect(principalHoldsGrants(undefined, 'user-1')).toBe(false)
  })
})

describe('governedSubjectHoldsGrants', () => {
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
    expect(governedSubjectHoldsGrants('user-1', cellRun(true), false)).toBe(true)
    expect(governedSubjectHoldsGrants('user-1', cellRun(false), false)).toBe(false)
    expect(governedSubjectHoldsGrants('user-1', cellRun(), false)).toBe(false)
  })
})
