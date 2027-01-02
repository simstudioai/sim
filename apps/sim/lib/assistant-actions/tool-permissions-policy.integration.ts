import { db } from '@sim/db'
import {
  auditLog,
  copilotAsyncToolCalls,
  copilotRuns,
  credential,
  member,
  permissionGroup,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, eq } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import {
  readOrganizationToolPermissions,
  updateOrganizationToolPermissions,
} from '@/lib/assistant-actions/application/tool-permissions'
import {
  loadAssistantToolPermissions,
  resolveAssistantToolPolicy,
} from '@/lib/assistant-actions/tool-permissions'
import {
  change,
  claim,
  credentialId,
  decide,
  input,
  jiraCredentialId,
  organizationId,
  otherCredentialId,
  ownerId,
  prepare,
  principal,
  read,
  registerToolPermissionsFixture,
  review,
  runId,
  salesforceCredentialId,
  secondCredentialId,
} from '@/lib/assistant-actions/tool-permissions.test-helpers'
import { resolveOrganizationPersonalToken } from '@/lib/credentials/application/resolve-organization-personal-token'
import {
  claimToolExecution,
  recordToolPermissionDecision,
} from '@/lib/mothership/async-runs/repository'
import { getToolMetadata } from '@/tools/metadata'

vi.hoisted(() => {
  Object.assign(process.env, {
    JIRA_CLIENT_ID: 'assistant-fixture-client',
    JIRA_CLIENT_SECRET: 'assistant-fixture-client-secret',
    GOOGLE_CLIENT_ID: 'assistant-google-fixture-client',
    GOOGLE_CLIENT_SECRET: 'assistant-google-fixture-secret',
    SALESFORCE_CLIENT_ID: 'assistant-salesforce-fixture-client',
    SALESFORCE_CLIENT_SECRET: 'assistant-salesforce-fixture-secret',
  })
})

registerToolPermissionsFixture()

/** What the owner used an admin exemption for, as the audit log lists it. */
async function exemptionMetadata() {
  const rows = await db
    .select({ metadata: auditLog.metadata })
    .from(auditLog)
    .where(and(eq(auditLog.actorId, ownerId), eq(auditLog.action, 'access.exemption_used')))
  return rows.map(({ metadata }) => metadata)
}

describe('organization Assistant tool permissions', () => {
  it('does not let Assistant grant itself permission', async () => {
    await expect(
      updateOrganizationToolPermissions.execute({
        principal: {
          kind: 'organization_delegated',
          serviceId: 'copilot',
          userIsActing: true,
          subjectUserId: ownerId,
          organizationId,
          delegationId: generateId(),
          audience: 'sim:assistant-actions',
          issuedAt: new Date(),
          expiresAt: new Date(Date.now() + 60_000),
          resourceScope: { chatId: generateId() },
        },
        input: {
          ...input,
          revision: 0,
          change: { kind: 'group', effect: 'write', policy: 'allow' },
        },
      })
    ).rejects.toThrow()
  })

  it('keeps account overrides isolated and rejects stale saves', async () => {
    await change(0, 'block')
    expect(
      (await read()).tools.find((tool) => tool.toolId === 'gmail_list_labels_v2')?.policy
    ).toBe('block')
    const second = await readOrganizationToolPermissions.execute({
      principal,
      input: { ...input, credentialId: secondCredentialId },
    })
    expect(second.tools.find((tool) => tool.toolId === 'gmail_list_labels_v2')?.policy).toBe(
      'allow'
    )
    await expect(change(0, 'allow')).rejects.toThrow('changed')
    expect(
      (await read()).tools.find((tool) => tool.toolId === 'gmail_list_labels_v2')?.policy
    ).toBe('block')
  })

  it('commits exactly one concurrent save from the same revision', async () => {
    const results = await Promise.allSettled([change(0, 'ask'), change(0, 'block')])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
    expect((await read()).revision).toBe(1)
  })

  it('limits a bulk Allow to the operations and versions the user could review', async () => {
    await updateOrganizationToolPermissions.execute({
      principal,
      input: { ...input, revision: 0, change: { kind: 'group', effect: 'read', policy: 'allow' } },
    })
    const saved = await loadAssistantToolPermissions({ ...input, userId: ownerId })
    const tool = getToolMetadata('gmail_list_labels_v2')
    if (!tool?.assistant) throw new Error('Fixture operation is unavailable')
    expect(
      resolveAssistantToolPolicy(saved, 'gmail_list_labels_v2', tool.effect, tool.assistant)
    ).toBe('allow')
    expect(
      resolveAssistantToolPolicy(saved, 'gmail_list_labels_v2', tool.effect, {
        version: tool.assistant.version + 1,
      })
    ).toBe('ask')
    expect(resolveAssistantToolPolicy(saved, 'future_operation', tool.effect, tool.assistant)).toBe(
      'ask'
    )
  })

  it.each(['ask', 'block'] as const)(
    'replaces hidden tool grants when the group changes to %s',
    async (policy) => {
      await change(0, 'allow')
      const policyGroupId = generateId()
      await db.insert(permissionGroup).values({
        id: policyGroupId,
        organizationId,
        name: 'Hidden operation fixture',
        createdBy: ownerId,
        isDefault: true,
        config: { deniedTools: ['gmail_list_labels_v2'] },
      })
      try {
        expect((await read()).tools.some((tool) => tool.toolId === 'gmail_list_labels_v2')).toBe(
          false
        )
        await updateOrganizationToolPermissions.execute({
          principal,
          input: { ...input, revision: 1, change: { kind: 'group', effect: 'read', policy } },
        })
        await db.delete(permissionGroup).where(eq(permissionGroup.id, policyGroupId))
        expect(
          (await read()).tools.find((tool) => tool.toolId === 'gmail_list_labels_v2')?.policy
        ).toBe(policy)
      } finally {
        await db.delete(permissionGroup).where(eq(permissionGroup.id, policyGroupId))
      }
    }
  )

  it('refuses a member automatic approval the group withholds, and records an admin using it', async () => {
    const policyGroupId = generateId()
    await db.insert(permissionGroup).values({
      id: policyGroupId,
      organizationId,
      name: 'Approval required fixture',
      createdBy: ownerId,
      isDefault: true,
      config: { disableToolAutoApproval: true },
    })
    try {
      await expect(change(0, 'allow')).rejects.toThrow('Your organization requires tool approval.')
      await db.update(member).set({ role: 'admin' }).where(eq(member.userId, ownerId))
      await read()
      await change(0, 'allow')
      await vi.waitFor(async () =>
        expect(await exemptionMetadata()).toEqual([
          expect.objectContaining({
            operation: 'assistant_actions.permissions.update',
            restriction: 'copilot.tool_auto_approval',
          }),
        ])
      )
    } finally {
      await db.update(member).set({ role: 'member' }).where(eq(member.userId, ownerId))
      await db.delete(permissionGroup).where(eq(permissionGroup.id, policyGroupId))
      await db.delete(auditLog).where(eq(auditLog.actorId, ownerId))
    }
  })

  it('refuses a member a tool the group denies, and records an admin using it', async () => {
    const toolId = 'salesforce_update_task'
    const policyGroupId = generateId()
    await db.insert(permissionGroup).values({
      id: policyGroupId,
      organizationId,
      name: 'Denied tool fixture',
      createdBy: ownerId,
      isDefault: true,
      config: { deniedTools: [toolId] },
    })
    const useTool = () =>
      resolveOrganizationPersonalToken.execute({
        principal: {
          kind: 'organization_delegated',
          serviceId: 'copilot',
          userIsActing: true,
          subjectUserId: ownerId,
          organizationId,
          delegationId: generateId(),
          audience: 'sim:knowledge',
          issuedAt: new Date(),
          expiresAt: new Date(Date.now() + 60_000),
          resourceScope: { chatId: generateId() },
        },
        input: {
          organizationId,
          credentialId: salesforceCredentialId,
          expectedProviderId: 'salesforce',
          requiredScopes: [],
          toolId,
        },
      })
    try {
      await expect(useTool()).rejects.toThrow('This integration operation is unavailable.')
      await db.update(member).set({ role: 'admin' }).where(eq(member.userId, ownerId))
      /** Past the group, and stopped by the fixture account having no Salesforce site. */
      await expect(useTool()).rejects.toThrow('account destination could not be verified')
      await vi.waitFor(async () =>
        expect(await exemptionMetadata()).toEqual([
          expect.objectContaining({
            operation: 'credentials.organization.personal.use',
            restriction: `tool:${toolId}`,
          }),
        ])
      )
    } finally {
      await db.update(member).set({ role: 'member' }).where(eq(member.userId, ownerId))
      await db.delete(permissionGroup).where(eq(permissionGroup.id, policyGroupId))
      await db.delete(auditLog).where(eq(auditLog.actorId, ownerId))
    }
  })

  it('refuses an unreviewed or unrelated operation', async () => {
    for (const toolId of ['gmail_delete_label', 'jira_get_project', 'unregistered_operation']) {
      await expect(
        updateOrganizationToolPermissions.execute({
          principal,
          input: { ...input, revision: 0, change: { kind: 'tool', toolId, policy: 'allow' } },
        })
      ).rejects.toThrow('unavailable')
    }
  })

  it('rechecks membership after a settings view was loaded', async () => {
    await read()
    await db.delete(member).where(eq(member.userId, ownerId))
    await expect(change(0, 'allow')).rejects.toThrow()
  })

  it('lets a disconnected account be restricted without granting new automatic access', async () => {
    await db
      .update(credential)
      .set({ managedOauthStatus: 'revoked' })
      .where(eq(credential.id, credentialId))
    await expect(change(0, 'allow')).rejects.toThrow('Reconnect')
    await change(0, 'block')
    expect(
      (await read()).tools.find((tool) => tool.toolId === 'gmail_list_labels_v2')?.policy
    ).toBe('block')
  })

  it('requires fresh permission at admission and holds a newly restricted read', async () => {
    const call = await prepare()
    await change(0, 'ask')
    expect(await claim(call)).toMatchObject({ outcome: 'awaiting_permission' })
    expect(await recordToolPermissionDecision(call.toolCallId, 'allow')).toBeNull()
    const proposal = (await review()).actions[0]
    if (!proposal) throw new Error('Pending action not available for review')
    await decide(call.toolCallId, proposal.proposalVersion, 'allow')
    expect(await claim(call)).toMatchObject({ outcome: 'claimed' })
  })

  it('does not let the general execution lane bypass Assistant policy', async () => {
    const call = await prepare()
    expect(await claimToolExecution({ ...call, userId: ownerId })).toMatchObject({
      outcome: 'existing',
    })
    expect(await claim(call)).toMatchObject({ outcome: 'claimed' })
  })

  it.each(['block', 'revoked', 'removed', 'closed', 'version'] as const)(
    'refuses admission after %s without starting the action',
    async (restriction) => {
      const call = await prepare()
      if (restriction === 'block') await change(0, 'block')
      if (restriction === 'revoked')
        await db
          .update(credential)
          .set({ managedOauthStatus: 'revoked' })
          .where(eq(credential.id, credentialId))
      if (restriction === 'removed') await db.delete(member).where(eq(member.userId, ownerId))
      if (restriction === 'closed')
        await db
          .update(copilotRuns)
          .set({ toolAdmissionClosedAt: new Date() })
          .where(eq(copilotRuns.id, runId))
      if (restriction === 'version')
        await db
          .update(copilotAsyncToolCalls)
          .set({ assistantAction: { credentialId, operationVersion: 999, effect: 'read' } })
          .where(eq(copilotAsyncToolCalls.toolCallId, call.toolCallId))
      await expect(claim(call)).rejects.toThrow()
      const [row] = await db
        .select({ started: copilotAsyncToolCalls.executionStartedAt })
        .from(copilotAsyncToolCalls)
        .where(eq(copilotAsyncToolCalls.toolCallId, call.toolCallId))
      expect(row?.started).toBeNull()
    }
  )

  it('admits exactly one owner when two controllers race', async () => {
    const call = await prepare()
    const outcomes = await Promise.all([claim(call), claim({ ...call, ownerToken: generateId() })])
    expect(outcomes.filter((result) => result.outcome === 'claimed')).toHaveLength(1)
  })

  it('binds review to the proposal and commits edits with the decision', async () => {
    const call = await prepare('jira_write', {
      credential: jiraCredentialId,
      domain: 'fixture.atlassian.net',
      projectId: 'APP',
      issueType: 'Task',
      summary: 'Original summary',
      description: 'Original description',
    })
    const proposal = (await review()).actions.find(
      (action) => action.toolCallId === call.toolCallId
    )
    if (!proposal) throw new Error('Pending action not available for review')
    await expect(decide(call.toolCallId, '0'.repeat(64), 'allow')).rejects.toThrow('changed')
    await expect(
      decide(call.toolCallId, proposal.proposalVersion, 'allow', { credential: otherCredentialId })
    ).rejects.toThrow('editable')
    await expect(
      decide(call.toolCallId, proposal.proposalVersion, 'allow', { projectId: 'OTHER' })
    ).rejects.toThrow('editable')
    await decide(call.toolCallId, proposal.proposalVersion, 'allow', {
      summary: 'Reviewed summary',
    })
    expect(await claim(call)).toMatchObject({
      outcome: 'claimed',
      invocation: {
        args: {
          summary: 'Reviewed summary',
          description: 'Original description',
          projectId: 'APP',
          credential: jiraCredentialId,
        },
      },
    })
    expect((await review()).actions).toEqual([])
  })

  it('keeps Cancel available after the account is blocked', async () => {
    await change(0, 'ask')
    const call = await prepare()
    const proposal = (await review()).actions[0]
    if (!proposal) throw new Error('Pending action not available for review')
    await change(1, 'block')
    await expect(decide(call.toolCallId, proposal.proposalVersion, 'allow')).rejects.toThrow(
      'blocked'
    )
    expect(await decide(call.toolCallId, proposal.proposalVersion, 'skip')).toMatchObject({
      decision: 'skip',
      applied: true,
    })
  })

  it('returns the winning decision to two tabs racing on one proposal', async () => {
    await change(0, 'ask')
    const call = await prepare()
    const proposal = (await review()).actions[0]
    if (!proposal) throw new Error('Pending action not available for review')
    const results = await Promise.all([
      decide(call.toolCallId, proposal.proposalVersion, 'allow'),
      decide(call.toolCallId, proposal.proposalVersion, 'skip'),
    ])
    expect(results.filter((result) => result.applied)).toHaveLength(1)
    expect(new Set(results.map((result) => result.decision)).size).toBe(1)
  })
})
