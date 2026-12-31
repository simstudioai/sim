import {
  parsePrincipal,
  parsePrincipalFields,
  type Principal,
  PrincipalSubjectUserRequiredError,
  requirePrincipalSubjectUserId,
  resolvePrincipalAttribution,
  resolvePrincipalAuditAttribution,
  resolvePrincipalExecutionActorUserId,
  resolvePrincipalSubject,
  resolvePrincipalSubjectUserId,
  serializePrincipal,
  serializePrincipalFields,
  toPrincipalActor,
  type WorkflowExecutionPrincipal,
} from '@sim/auth/principal'
import { describe, expect, it } from 'vitest'
import { admitsPersonalApiKey } from '@/lib/core/application/oauth-authorization'
import { peopleOperations } from '@/lib/people/application/operations'
import { tableOperations } from '@/lib/table/application/operations'

describe('principal subject users', () => {
  it('does not assign a human, billing owner, or workflow authority to a Slack installation', () => {
    const principal = {
      kind: 'slack_installation',
      credentialId: 'credential',
      credentialVersion: 'secret-version',
      appId: 'app',
      teamId: 'team',
      eventId: 'event',
      receivedAt: new Date(),
    } as const
    expect(resolvePrincipalSubject(principal)).toBeNull()
    expect(resolvePrincipalAuditAttribution(principal)).toMatchObject({
      actorId: null,
      actorName: 'Slack Search',
    })
    expect(toPrincipalActor(principal)).not.toHaveProperty('credentialVersion')
    expect(() =>
      resolvePrincipalAttribution(principal, { workspaceBillingOwnerUserId: 'owner' })
    ).toThrow(PrincipalSubjectUserRequiredError)
    expect(() => parsePrincipal({ version: 1, principal })).toThrow(
      'Unsupported serialized principal kind'
    )
  })
  it('resolves the human subject represented by user-backed principals', () => {
    expect(
      requirePrincipalSubjectUserId({
        kind: 'session',
        userId: 'session-user',
        sessionId: 'session-1',
      })
    ).toBe('session-user')
    expect(
      requirePrincipalSubjectUserId({
        kind: 'personal_api_key',
        userId: 'key-user',
        keyId: 'key-1',
        access: 'write',
      })
    ).toBe('key-user')
    expect(
      requirePrincipalSubjectUserId({
        kind: 'delegated',
        serviceId: 'copilot',
        userIsActing: true,
        subjectUserId: 'delegated-user',
        workspaceId: 'workspace-1',
        delegationId: 'delegation-1',
        audience: 'sim:test',
        issuedAt: new Date('2026-01-01T00:00:00Z'),
        expiresAt: new Date('2026-01-01T00:05:00Z'),
      })
    ).toBe('delegated-user')
  })

  it('resolves the same subject without demanding one', () => {
    expect(
      resolvePrincipalSubjectUserId({
        kind: 'session',
        userId: 'session-user',
        sessionId: 'session-1',
      })
    ).toBe('session-user')
    expect(
      resolvePrincipalSubjectUserId({
        kind: 'delegated',
        serviceId: 'executor',
        subjectUserId: 'delegated-user',
        workspaceId: 'workspace-1',
        delegationId: 'delegation-1',
        audience: 'sim:test',
        issuedAt: new Date('2026-01-01T00:00:00Z'),
        expiresAt: new Date('2026-01-01T00:05:00Z'),
      })
    ).toBe('delegated-user')
  })

  it('answers undefined for an actorless caller rather than throwing', () => {
    // The distinction the two helpers exist to make visible: a schedule, a webhook
    // with no external subject, and a workspace key are all authorized callers that
    // simply have no person. Attribution-only reads take this branch.
    expect(
      resolvePrincipalSubjectUserId({
        kind: 'system',
        serviceId: 'schedule',
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
      })
    ).toBeUndefined()
    expect(
      resolvePrincipalSubjectUserId({
        kind: 'delegated',
        serviceId: 'executor',
        workspaceId: 'workspace-1',
        delegationId: 'delegation-1',
        audience: 'sim:test',
        issuedAt: new Date('2026-01-01T00:00:00Z'),
        expiresAt: new Date('2026-01-01T00:05:00Z'),
        delegationContext: {
          kind: 'workflow_execution',
          workflowId: 'workflow-1',
          principal: {
            kind: 'system',
            serviceId: 'schedule',
            workspaceId: 'workspace-1',
            workflowId: 'workflow-1',
          },
        },
      })
    ).toBeUndefined()
    expect(
      resolvePrincipalSubjectUserId({
        kind: 'workspace_api_key',
        keyId: 'key-1',
        access: 'write',
        workspaceId: 'workspace-1',
      })
    ).toBeUndefined()
  })

  it('resolves only a principal-bound compatibility actor for actorless execution', () => {
    const principal = {
      kind: 'delegated' as const,
      serviceId: 'executor' as const,
      workspaceId: 'workspace-1',
      delegationId: 'delegation-1',
      audience: 'sim:test',
      issuedAt: new Date('2026-01-01T00:00:00Z'),
      expiresAt: new Date('2026-01-01T00:05:00Z'),
      delegationContext: {
        kind: 'workflow_execution' as const,
        workflowId: 'workflow-1',
        currentWorkflow: {
          workflowId: 'workflow-1',
          mode: 'deployment' as const,
          deploymentVersionId: 'deployment-1',
        },
        compatibilityActor: {
          kind: 'legacy_execution_user' as const,
          userId: 'execution-actor',
        },
      },
    }

    expect(resolvePrincipalSubjectUserId(principal)).toBeUndefined()
    expect(resolvePrincipalExecutionActorUserId(principal)).toBe('execution-actor')
    expect(
      resolvePrincipalExecutionActorUserId({
        ...principal,
        subjectUserId: 'authenticated-user',
      })
    ).toBe('authenticated-user')
    expect(
      resolvePrincipalExecutionActorUserId({
        ...principal,
        delegationContext: {
          ...principal.delegationContext,
          currentWorkflow: { workflowId: 'workflow-1', mode: 'draft' },
        },
      })
    ).toBeUndefined()
  })

  it('fails fast instead of fabricating a workspace-key subject', () => {
    expect(() =>
      requirePrincipalSubjectUserId({
        kind: 'workspace_api_key',
        keyId: 'key-1',
        access: 'write',
        workspaceId: 'workspace-1',
      })
    ).toThrow(PrincipalSubjectUserRequiredError)
  })

  it('fails fast instead of fabricating a Sim user for an external enrollment', () => {
    expect(() =>
      requirePrincipalSubjectUserId({
        kind: 'credential_group_enrollment',
        workspaceId: 'workspace-1',
        credentialGroupId: 'group-1',
        enrollmentId: 'enrollment-1',
        email: 'person@example.com',
        invitationTokenHash: 'hash-1',
      })
    ).toThrow(PrincipalSubjectUserRequiredError)
  })

  it('fails fast instead of fabricating a system subject', () => {
    expect(() =>
      requirePrincipalSubjectUserId({
        kind: 'system',
        serviceId: 'public_api',
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
      })
    ).toThrow(PrincipalSubjectUserRequiredError)
  })
})

describe('principal persistence', () => {
  it('round trips delegated principals and restores dates', () => {
    const principal = {
      kind: 'delegated' as const,
      serviceId: 'copilot' as const,
      userIsActing: true,
      subjectUserId: 'user-1',
      workspaceId: 'workspace-1',
      delegationId: 'delegation-1',
      audience: 'sim:workflows',
      issuedAt: new Date('2026-01-01T00:00:00.000Z'),
      expiresAt: new Date('2026-01-01T00:05:00.000Z'),
      resourceScope: { executionId: 'execution-1' },
    }

    const restored = parsePrincipalFields(structuredClone(serializePrincipalFields(principal)))

    expect(restored).toEqual(principal)
    expect(restored.kind === 'delegated' && restored.issuedAt).toBeInstanceOf(Date)
  })

  /**
   * A queued run is parsed by whichever deployment dequeues it, so a write key
   * must keep the shape an older parser accepts, and a principal written before
   * keys had an access level must come back as the full-access key it was.
   */
  it('keeps API-key access across deploys without widening a read key', () => {
    const writeKey = {
      kind: 'workspace_api_key' as const,
      workspaceId: 'workspace-1',
      keyId: 'key-1',
      access: 'write' as const,
    }
    const readKey = {
      kind: 'personal_api_key' as const,
      userId: 'user-1',
      keyId: 'key-2',
      access: 'read' as const,
    }

    expect(serializePrincipal(writeKey).principal).not.toHaveProperty('access')
    expect(parsePrincipal(structuredClone(serializePrincipal(writeKey)))).toEqual(writeKey)
    expect(serializePrincipal(readKey).principal).toMatchObject({ access: 'read' })
    expect(parsePrincipal(structuredClone(serializePrincipal(readKey)))).toEqual(readKey)
    expect(
      parsePrincipal({
        version: 1,
        principal: { kind: 'personal_api_key', userId: 'user-1', keyId: 'key-3' },
      })
    ).toEqual({ kind: 'personal_api_key', userId: 'user-1', keyId: 'key-3', access: 'write' })
    expect(() =>
      parsePrincipal({
        version: 1,
        principal: { ...readKey, access: 'admin' },
      })
    ).toThrow('access must be read or write')
  })

  it('leaves a key’s scopes out of a run, so a deployed parser reads it and Search stays closed', () => {
    const key = {
      kind: 'personal_api_key' as const,
      userId: 'user-1',
      keyId: 'key-1',
      access: 'write' as const,
      scopes: ['api:write', 'search:read'] as const,
      keyName: 'Deploy key',
    }
    const serialized = serializePrincipal(key)
    expect(serialized.principal).toEqual({
      kind: 'personal_api_key',
      userId: 'user-1',
      keyId: 'key-1',
    })
    const restored = parsePrincipal(serialized)
    if (restored.kind !== 'personal_api_key') throw new Error('Expected a personal key')
    expect(admitsPersonalApiKey(restored, peopleOperations.list)).toBe(false)
    expect(admitsPersonalApiKey(restored, tableOperations.create)).toBe(true)
  })

  it('rejects unknown versions, fields, and invalid dates', () => {
    expect(() =>
      parsePrincipal({
        version: 2,
        principal: { kind: 'session', userId: 'user-1', sessionId: 'session-1' },
      })
    ).toThrow('Unsupported serialized principal version')
    expect(() =>
      parsePrincipal({
        version: 1,
        principal: {
          kind: 'session',
          userId: 'user-1',
          sessionId: 'session-1',
          token: 'must-not-survive',
        },
      })
    ).toThrow('unsupported field token')
    expect(() =>
      parsePrincipal({
        version: 1,
        principal: {
          kind: 'delegated',
          serviceId: 'copilot',
          subjectUserId: 'user-1',
          workspaceId: 'workspace-1',
          delegationId: 'delegation-1',
          audience: 'sim:workflows',
          issuedAt: 'not-a-date',
          expiresAt: '2026-01-01T00:05:00.000Z',
        },
      })
    ).toThrow('issuedAt must be an ISO timestamp')
  })

  it('does not accept Credential Group invitation principals', () => {
    expect(() =>
      parsePrincipal({
        version: 1,
        principal: {
          kind: 'credential_group_enrollment',
          workspaceId: 'workspace-1',
          credentialGroupId: 'group-1',
          enrollmentId: 'enrollment-1',
          email: 'person@example.com',
          invitationTokenHash: 'hash-1',
        },
      })
    ).toThrow('cannot be persisted')
  })

  it('round trips a verified external webhook subject', () => {
    const principal = {
      kind: 'system' as const,
      serviceId: 'webhook' as const,
      workspaceId: 'workspace-1',
      workflowId: 'workflow-1',
      webhookId: 'webhook-1',
      provider: 'slack',
      subject: {
        kind: 'external_user' as const,
        provider: 'slack',
        tenantId: 'T123',
        subjectId: 'U123',
      },
    }

    expect(parsePrincipal(serializePrincipal(principal))).toEqual(principal)
  })

  it('round trips an authenticated chat email subject', () => {
    const principal = {
      kind: 'system' as const,
      serviceId: 'chat' as const,
      workspaceId: 'workspace-1',
      workflowId: 'workflow-1',
      subject: {
        kind: 'authenticated_email' as const,
        email: 'person@example.com',
      },
    }

    expect(parsePrincipal(serializePrincipal(principal))).toEqual(principal)
  })

  it('rejects incomplete or cross-provider webhook identity', () => {
    expect(() =>
      parsePrincipal({
        version: 1,
        principal: {
          kind: 'system',
          serviceId: 'webhook',
          workspaceId: 'workspace-1',
          workflowId: 'workflow-1',
        },
      })
    ).toThrow('require webhookId and provider')
    expect(() =>
      parsePrincipal({
        version: 1,
        principal: {
          kind: 'system',
          serviceId: 'webhook',
          workspaceId: 'workspace-1',
          workflowId: 'workflow-1',
          webhookId: 'webhook-1',
          provider: 'slack',
          subject: {
            kind: 'external_user',
            provider: 'discord',
            tenantId: 'T123',
            subjectId: 'U123',
          },
        },
      })
    ).toThrow('subject provider must match')
  })

  it('rejects subjects on the wrong system surface', () => {
    expect(() =>
      parsePrincipal({
        version: 1,
        principal: {
          kind: 'system',
          serviceId: 'chat',
          workspaceId: 'workspace-1',
          workflowId: 'workflow-1',
          subject: {
            kind: 'external_user',
            provider: 'slack',
            tenantId: 'T123',
            subjectId: 'U123',
          },
        },
      })
    ).toThrow('Unsupported serialized principal subject kind external_user')

    expect(() =>
      parsePrincipal({
        version: 1,
        principal: {
          kind: 'system',
          serviceId: 'schedule',
          workspaceId: 'workspace-1',
          workflowId: 'workflow-1',
          subject: { kind: 'authenticated_email', email: 'person@example.com' },
        },
      })
    ).toThrow('cannot carry a subject')
  })
})

describe('principal subjects', () => {
  it('keeps Sim, external, and authenticated-email subjects distinct', () => {
    expect(
      resolvePrincipalSubject({ kind: 'session', userId: 'user-1', sessionId: 'session-1' })
    ).toEqual({ kind: 'sim_user', userId: 'user-1' })
    expect(
      resolvePrincipalSubject({
        kind: 'system',
        serviceId: 'webhook',
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
        webhookId: 'webhook-1',
        provider: 'slack',
        subject: {
          kind: 'external_user',
          provider: 'slack',
          tenantId: 'T123',
          subjectId: 'U123',
        },
      })
    ).toEqual({
      kind: 'external_user',
      provider: 'slack',
      tenantId: 'T123',
      subjectId: 'U123',
    })
    expect(
      resolvePrincipalSubject({
        kind: 'system',
        serviceId: 'chat',
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
        subject: { kind: 'authenticated_email', email: 'person@example.com' },
      })
    ).toEqual({ kind: 'authenticated_email', email: 'person@example.com' })
    expect(
      resolvePrincipalSubject({
        kind: 'system',
        serviceId: 'schedule',
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
      })
    ).toBeNull()
  })
})

describe('principal actors', () => {
  it('maps every principal to an audit actor without billing-owner substitution', () => {
    expect(
      resolvePrincipalAuditAttribution({
        kind: 'session',
        userId: 'user-1',
        sessionId: 'session-1',
      })
    ).toEqual({
      actor: { kind: 'session', userId: 'user-1' },
      actorId: 'user-1',
    })
    expect(
      resolvePrincipalAuditAttribution({
        kind: 'delegated',
        serviceId: 'copilot',
        userIsActing: true,
        subjectUserId: 'user-2',
        workspaceId: 'workspace-1',
        delegationId: 'delegation-1',
        audience: 'sim:workspace-files',
        issuedAt: new Date('2026-01-01T00:00:00Z'),
        expiresAt: new Date('2026-01-01T00:05:00Z'),
      })
    ).toMatchObject({ actorId: 'user-2' })
    expect(
      resolvePrincipalAuditAttribution({
        kind: 'workspace_api_key',
        keyId: 'key-1',
        access: 'write',
        workspaceId: 'workspace-1',
      })
    ).toEqual({
      actor: { kind: 'workspace_api_key', keyId: 'key-1', workspaceId: 'workspace-1' },
      actorId: null,
      actorName: 'Workspace API key',
    })
    expect(
      resolvePrincipalAuditAttribution({
        kind: 'credential_group_enrollment',
        workspaceId: 'workspace-1',
        credentialGroupId: 'group-1',
        enrollmentId: 'enrollment-1',
        email: 'person@example.com',
        invitationTokenHash: 'hash-1',
      })
    ).toEqual({
      actor: {
        kind: 'credential_group_enrollment',
        workspaceId: 'workspace-1',
        credentialGroupId: 'group-1',
        enrollmentId: 'enrollment-1',
        email: 'person@example.com',
      },
      actorId: null,
      actorName: 'person@example.com',
    })
  })

  describe('a Chat turn answering someone Sim could not identify', () => {
    const turn = {
      subjectUserId: 'user-1',
      delegationId: 'delegation-1',
      audience: 'sim:test',
      issuedAt: new Date('2026-01-01T00:00:00Z'),
      expiresAt: new Date('2026-01-01T00:05:00Z'),
    }
    const chatTurn = (userIsActing: boolean) => ({
      ...turn,
      kind: 'delegated' as const,
      serviceId: 'copilot' as const,
      workspaceId: 'workspace-1',
      userIsActing,
    })
    const run = (
      startedBy: WorkflowExecutionPrincipal | undefined,
      holdsGrants?: boolean
    ): Principal => ({
      ...turn,
      kind: 'delegated',
      serviceId: 'executor',
      workspaceId: 'workspace-1',
      delegationContext: {
        kind: 'workflow_execution',
        workflowId: 'workflow-1',
        ...(startedBy ? { principal: startedBy } : {}),
        ...(holdsGrants === undefined
          ? {}
          : { governedSubject: { userId: 'user-1', holdsGrants } }),
      },
    })
    const organizationTurn = (userIsActing: boolean): Principal => ({
      ...turn,
      kind: 'organization_delegated',
      serviceId: 'copilot',
      organizationId: 'org-1',
      resourceScope: { chatId: 'chat-1' },
      userIsActing,
    })
    /** A carrier that dropped the bit beside the principal, as the integration catalog's does. */
    const restoredWithoutBit = parsePrincipal(serializePrincipal(chatTurn(true)))

    it.each<[string, Principal]>([
      ['its own operations', chatTurn(false)],
      ['its organization operations', organizationTurn(false)],
      ['a run it started', run(chatTurn(false))],
      ['a tool call bound to no run', run(undefined, false)],
    ])('names no one for %s', (_label, principal) => {
      expect(resolvePrincipalAuditAttribution(principal)).toMatchObject({
        actorId: null,
        actorName: 'Unattributed chat turn',
      })
    })

    it.each<[string, Principal]>([
      ['their own turn', organizationTurn(true)],
      ['a run they started', run(chatTurn(true), false)],
      ['a run decided as theirs, restored without the bit', run(restoredWithoutBit, true)],
      ['a run bound without a decision', run(undefined)],
    ])('still names the person for %s', (_label, principal) => {
      expect(resolvePrincipalAuditAttribution(principal).actorId).toBe('user-1')
    })
  })

  it('projects principals into their shared actor identity', () => {
    expect(
      toPrincipalActor({
        kind: 'personal_api_key',
        keyId: 'key-1',
        access: 'write',
        userId: 'user-1',
      })
    ).toEqual({ kind: 'personal_api_key', keyId: 'key-1', userId: 'user-1' })

    expect(
      toPrincipalActor({
        kind: 'delegated',
        serviceId: 'copilot',
        userIsActing: true,
        subjectUserId: 'user-1',
        workspaceId: 'workspace-1',
        delegationId: 'delegation-1',
        audience: 'sim:workspace-files',
        issuedAt: new Date('2026-01-01T00:00:00Z'),
        expiresAt: new Date('2026-01-01T00:05:00Z'),
        resourceScope: { chatId: 'chat-1', executionId: 'turn-1', fileId: 'file-1' },
      })
    ).toEqual({
      kind: 'delegated',
      serviceId: 'copilot',
      subjectUserId: 'user-1',
      delegationId: 'delegation-1',
      chatId: 'chat-1',
      chatExecutionId: 'turn-1',
    })
  })

  it('uses the workspace billing owner for workspace-key attribution', () => {
    expect(
      resolvePrincipalAttribution(
        { kind: 'workspace_api_key', keyId: 'key-1', access: 'write', workspaceId: 'workspace-1' },
        { workspaceBillingOwnerUserId: 'billing-owner-1' }
      )
    ).toEqual({
      actor: { kind: 'workspace_api_key', keyId: 'key-1', workspaceId: 'workspace-1' },
      attributedUserId: 'billing-owner-1',
      isStandIn: true,
    })
  })

  it('attributes user-backed principals to their human subject', () => {
    expect(
      resolvePrincipalAttribution({ kind: 'session', userId: 'user-1', sessionId: 'session-1' })
    ).toMatchObject({ attributedUserId: 'user-1', isStandIn: false })
    expect(
      resolvePrincipalAttribution({
        kind: 'personal_api_key',
        keyId: 'key-1',
        access: 'write',
        userId: 'user-2',
      })
    ).toMatchObject({ attributedUserId: 'user-2', isStandIn: false })
    expect(
      resolvePrincipalAttribution({
        kind: 'delegated',
        serviceId: 'copilot',
        userIsActing: true,
        subjectUserId: 'user-3',
        workspaceId: 'workspace-1',
        delegationId: 'delegation-1',
        audience: 'sim:workspace-files',
        issuedAt: new Date('2026-01-01T00:00:00Z'),
        expiresAt: new Date('2026-01-01T00:05:00Z'),
      })
    ).toMatchObject({ attributedUserId: 'user-3', isStandIn: false })
  })

  it('uses the workspace billing owner only for actorless execution attribution', () => {
    const principal = {
      kind: 'delegated' as const,
      serviceId: 'executor' as const,
      workspaceId: 'workspace-1',
      delegationId: 'delegation-1',
      audience: 'sim:tables',
      issuedAt: new Date('2026-01-01T00:00:00Z'),
      expiresAt: new Date('2026-01-01T00:05:00Z'),
      delegationContext: {
        kind: 'workflow_execution' as const,
        workflowId: 'workflow-1',
        principal: {
          kind: 'system' as const,
          serviceId: 'webhook' as const,
          workspaceId: 'workspace-1',
          workflowId: 'workflow-1',
          webhookId: 'webhook-1',
          provider: 'generic',
        },
      },
    }

    expect(
      resolvePrincipalAttribution(principal, {
        workspaceBillingOwnerUserId: 'billing-owner-1',
      })
    ).toEqual({
      actor: {
        kind: 'delegated',
        serviceId: 'executor',
        delegationId: 'delegation-1',
        workflowId: 'workflow-1',
      },
      attributedUserId: 'billing-owner-1',
      isStandIn: true,
    })
    expect(resolvePrincipalSubject(principal)).toBeNull()
    expect(() => resolvePrincipalAttribution(principal)).toThrow(PrincipalSubjectUserRequiredError)
  })

  it('fails fast when workspace-key attribution has no billing owner', () => {
    expect(() =>
      resolvePrincipalAttribution({
        kind: 'workspace_api_key',
        keyId: 'key-1',
        access: 'write',
        workspaceId: 'workspace-1',
      })
    ).toThrow('Workspace API key attribution requires a workspace billing owner')
  })

  it('fails fast when external enrollment identity is used for user attribution', () => {
    expect(() =>
      resolvePrincipalAttribution({
        kind: 'credential_group_enrollment',
        workspaceId: 'workspace-1',
        credentialGroupId: 'group-1',
        enrollmentId: 'enrollment-1',
        email: 'person@example.com',
        invitationTokenHash: 'hash-1',
      })
    ).toThrow(PrincipalSubjectUserRequiredError)
  })
})
