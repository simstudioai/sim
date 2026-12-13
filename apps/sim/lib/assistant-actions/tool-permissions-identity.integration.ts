import { db } from '@sim/db'
import {
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  credentialGroupEnrollmentLink,
} from '@sim/db/schema'
import { readTestRedisUrl } from '@sim/db/testing/test-infrastructure'
import { sha256Hex } from '@sim/security/hash'
import { generateId } from '@sim/utils/id'
import { and, eq, ne } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { listOrganizationAssistantActionReceipts } from '@/lib/assistant-actions/application/receipts'
import {
  chatId,
  claim,
  decide,
  deliver,
  enrollmentId,
  groupId,
  jiraCredentialId,
  organizationId,
  ownerId,
  prepare,
  principal,
  registerToolPermissionsFixture,
  review,
  salesforceCredentialId,
} from '@/lib/assistant-actions/tool-permissions.test-helpers'
import { env } from '@/lib/core/config/env'
import { closeRedisConnection } from '@/lib/core/config/redis'
import type { CredentialGroupOAuthContext } from '@/lib/credential-groups/enrollments'
import {
  completeCredentialGroupOAuth,
  startCredentialGroupOAuth,
} from '@/lib/credential-groups/oauth'
import type { CredentialGroupConnectionIntent } from '@/lib/credential-groups/oauth-intent'
import { consumeCredentialGroupOAuthAttempt } from '@/lib/credential-groups/oauth-state'
import { getCredentialGroupProviderAdapter } from '@/lib/credential-groups/provider-registry'
import { decryptManagedOAuthTokenSet } from '@/lib/credentials/managed-oauth'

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

describe('Managed account identity across Assistant approvals', () => {
  const originalRedisUrl = env.REDIS_URL

  beforeAll(() => {
    Object.assign(env, { REDIS_URL: readTestRedisUrl() })
  })

  afterAll(async () => {
    await closeRedisConnection()
    Object.assign(env, { REDIS_URL: originalRedisUrl })
  })

  it.each([
    {
      name: 'reconnect refuses another subject',
      provider: 'jira',
      mode: 'reconnect',
      changedSubject: true,
      storedTenant: null,
      returnedTenant: null,
      accepted: false,
    },
    {
      name: 'reconnect permits an email rename for the same subject',
      provider: 'jira',
      mode: 'reconnect',
      changedSubject: false,
      storedTenant: null,
      returnedTenant: null,
      accepted: true,
    },
    {
      name: 'legacy enrollment refuses another subject before approval',
      provider: 'jira',
      mode: 'legacy',
      changedSubject: true,
      storedTenant: null,
      returnedTenant: null,
      accepted: false,
    },
    {
      name: 'create adds another subject separately, leaving the approval on the disconnected account',
      provider: 'jira',
      mode: 'restore',
      changedSubject: true,
      storedTenant: null,
      returnedTenant: null,
      accepted: true,
    },
    {
      name: 'create restores the same disconnected account',
      provider: 'jira',
      mode: 'restore',
      changedSubject: false,
      storedTenant: null,
      returnedTenant: null,
      accepted: true,
    },
    {
      name: 'another unused option creates a separate account without moving an approval',
      provider: 'jira',
      mode: 'new',
      changedSubject: true,
      storedTenant: null,
      returnedTenant: null,
      accepted: true,
    },
    {
      name: 'reconnect refuses another tenant for the same subject',
      provider: 'salesforce',
      mode: 'reconnect',
      changedSubject: false,
      storedTenant: 'fixture-tenant',
      returnedTenant: 'another-tenant',
      accepted: false,
    },
    {
      name: 'legacy enrollment does not treat a null tenant as a wildcard',
      provider: 'salesforce',
      mode: 'legacy',
      changedSubject: false,
      storedTenant: null,
      returnedTenant: 'another-tenant',
      accepted: false,
    },
    {
      name: 'reconnect refuses removal of the bound tenant',
      provider: 'salesforce',
      mode: 'reconnect',
      changedSubject: false,
      storedTenant: 'fixture-tenant',
      returnedTenant: null,
      accepted: false,
    },
    {
      name: 'reconnect permits an email rename within the same tenant',
      provider: 'salesforce',
      mode: 'reconnect',
      changedSubject: false,
      storedTenant: 'fixture-tenant',
      returnedTenant: 'fixture-tenant',
      accepted: true,
    },
  ] as const)('$name', async (scenario) => {
    const selectedCredentialId =
      scenario.provider === 'jira' ? jiraCredentialId : salesforceCredentialId
    const [originalCredential] = await db
      .select()
      .from(credential)
      .where(eq(credential.id, selectedCredentialId))
    const [originalEnrollment] = await db
      .select()
      .from(credentialGroupEnrollment)
      .where(eq(credentialGroupEnrollment.id, enrollmentId))
    const [group] = await db.select().from(credentialGroup).where(eq(credentialGroup.id, groupId))
    const configuredOption = group?.options.find((option) => option.id === scenario.provider)
    if (!originalCredential || !originalEnrollment || !group || !configuredOption)
      throw new Error('Managed account fixture is incomplete')

    const addsSeparateAccount =
      scenario.mode === 'new' || (scenario.mode === 'restore' && scenario.changedSubject)
    const option =
      scenario.mode === 'new'
        ? { ...configuredOption, id: generateId(), label: 'Second Jira account' }
        : configuredOption
    const options = scenario.mode === 'new' ? [...group.options, option] : group.options
    const policy = await getCredentialGroupProviderAdapter(scenario.provider).getPolicy(
      undefined,
      {}
    )
    const invitationToken = generateId()
    const chosenSubject = scenario.changedSubject
      ? `another-subject-${generateId()}`
      : selectedCredentialId
    const chosenEmail = 'renamed-account@example.test'
    const freshToken = `fresh-account-token-${generateId()}`
    const requests: Array<{ authorization: string | null; body: unknown }> = []
    const originalFetch = globalThis.fetch
    const provider = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = new Request(input, init)
      if (
        request.url === 'https://auth.atlassian.com/oauth/token' ||
        request.url === 'https://login.salesforce.com/services/oauth2/token'
      ) {
        return Response.json({
          access_token: freshToken,
          refresh_token: 'fresh-fixture-refresh-token',
          token_type: 'Bearer',
          scope: policy.requiredScopes.join(' '),
          expires_in: 3600,
        })
      }
      if (request.url === 'https://api.atlassian.com/me') {
        return Response.json({
          account_type: 'atlassian',
          account_id: chosenSubject,
          account_status: 'active',
          email: chosenEmail,
        })
      }
      if (request.url === 'https://login.salesforce.com/services/oauth2/userinfo') {
        return Response.json({
          user_id: chosenSubject,
          email: chosenEmail,
          email_verified: true,
          organization_id: scenario.returnedTenant,
        })
      }
      if (request.url === 'https://api.atlassian.com/oauth/token/accessible-resources') {
        return Response.json([
          { id: '11111111-1111-4111-8111-111111111111', url: 'https://fixture.atlassian.net' },
        ])
      }
      if (
        request.url ===
        'https://api.atlassian.com/ex/jira/11111111-1111-4111-8111-111111111111/rest/api/3/issue'
      ) {
        requests.push({
          authorization: request.headers.get('authorization'),
          body: await request.json(),
        })
        return Response.json({ id: '10001', key: 'SIM-1', self: request.url }, { status: 201 })
      }
      const hostname = new URL(request.url).hostname
      if (hostname !== 'localhost' && hostname !== '127.0.0.1')
        throw new Error(`Unexpected external fixture request: ${request.url}`)
      return originalFetch(input, init)
    })

    try {
      await db
        .update(credential)
        .set({
          providerSubjectId: selectedCredentialId,
          providerTenantId: scenario.storedTenant,
          managedOauthStatus: 'active',
          revokedAt: null,
        })
        .where(eq(credential.id, selectedCredentialId))
      await db.insert(credentialGroupEnrollmentLink).values({
        id: generateId(),
        enrollmentId,
        tokenHash: sha256Hex(invitationToken),
        purpose: 'email',
        expiresAt: new Date(Date.now() + 60_000),
      })
      if (scenario.mode === 'new') {
        await db.update(credentialGroup).set({ options }).where(eq(credentialGroup.id, groupId))
      }

      let pending:
        | { call: Awaited<ReturnType<typeof prepare>>; proposalVersion: string }
        | undefined
      if (scenario.provider === 'jira') {
        const call = await prepare('jira_write', {
          credential: jiraCredentialId,
          domain: 'fixture.atlassian.net',
          projectId: 'SIM',
          issueType: 'Task',
          summary: 'Original proposal',
        })
        const proposal = (await review()).actions.find(
          (action) => action.toolCallId === call.toolCallId
        )
        if (!proposal) throw new Error('Expected a pending action review')
        pending = { call, proposalVersion: proposal.proposalVersion }
        if (scenario.mode !== 'legacy') {
          await decide(call.toolCallId, proposal.proposalVersion, 'allow', {
            summary: 'Reviewed summary',
          })
        }
      }

      if (scenario.mode === 'restore') {
        await db
          .update(credential)
          .set({ managedOauthStatus: 'revoked', revokedAt: new Date() })
          .where(eq(credential.id, selectedCredentialId))
      }
      const [beforeOAuth] = await db
        .select()
        .from(credential)
        .where(eq(credential.id, selectedCredentialId))
      if (!beforeOAuth?.encryptedOauthTokenSet)
        throw new Error('Managed credential token envelope disappeared')
      const context: CredentialGroupOAuthContext = {
        organizationId,
        enrollmentId,
        credentialGroupId: groupId,
        credentialGroupName: group.name,
        workspaceName: 'Assistant permission fixture',
        workspaceOwnerId: null,
        credentialOwnerId: ownerId,
        email: originalEnrollment.email,
        enrollmentStatus: originalEnrollment.status,
        option,
        options,
      }
      const connectionIntent: CredentialGroupConnectionIntent | undefined =
        scenario.mode === 'legacy'
          ? undefined
          : scenario.mode === 'restore' || scenario.mode === 'new'
            ? { kind: 'create' }
            : { kind: 'reconnect', credentialId: selectedCredentialId }
      const authorizationUrl = await startCredentialGroupOAuth(context, invitationToken, {
        connectionIntent,
      })
      const state = new URL(authorizationUrl).searchParams.get('state')
      if (!state) throw new Error('Fixture authorization did not return state')
      const attempt = await consumeCredentialGroupOAuthAttempt(state)
      if (!attempt || 'expired' in attempt)
        throw new Error('Fixture authorization state was unavailable')
      expect(await consumeCredentialGroupOAuthAttempt(state)).toBeNull()
      const completion = completeCredentialGroupOAuth(context, attempt, 'fixture-code')

      if (scenario.accepted) {
        const result = await completion
        expect(result).toMatchObject({
          created: addsSeparateAccount,
          displayName: chosenEmail,
        })
        if (addsSeparateAccount) expect(result.credentialId).not.toBe(selectedCredentialId)
        else expect(result.credentialId).toBe(selectedCredentialId)
        const [connected] = await db
          .select()
          .from(credential)
          .where(eq(credential.id, result.credentialId))
        expect(connected).toMatchObject({
          credentialGroupEnrollmentId: enrollmentId,
          credentialGroupOptionId: option.id,
          providerSubjectId: chosenSubject,
          providerTenantId: scenario.returnedTenant,
          displayName: chosenEmail,
          managedOauthStatus: 'active',
          revokedAt: null,
        })
        if (!connected?.encryptedOauthTokenSet)
          throw new Error('Connected account has no token envelope')
        expect(await decryptManagedOAuthTokenSet(connected.encryptedOauthTokenSet)).toMatchObject({
          accessToken: freshToken,
        })
      } else {
        await expect(completion).rejects.toMatchObject({ statusCode: 409 })
      }

      if (!scenario.accepted || addsSeparateAccount) {
        const [unchanged] = await db
          .select()
          .from(credential)
          .where(eq(credential.id, selectedCredentialId))
        expect(unchanged).toEqual(beforeOAuth)
      }

      if (pending) {
        if (scenario.mode === 'restore' && (!scenario.accepted || addsSeparateAccount)) {
          await expect(claim(pending.call)).rejects.toThrow()
          expect(requests).toEqual([])
        } else {
          if (scenario.mode === 'legacy') {
            await decide(pending.call.toolCallId, pending.proposalVersion, 'allow', {
              summary: 'Reviewed summary',
            })
          }
          const delivered = await deliver(pending.call)
          expect(delivered.status, JSON.stringify(delivered)).toBe('success')
          const originalToken = await decryptManagedOAuthTokenSet(
            beforeOAuth.encryptedOauthTokenSet
          )
          expect(requests).toHaveLength(1)
          expect(requests[0]).toMatchObject({
            authorization: `Bearer ${
              scenario.accepted && scenario.mode !== 'new' ? freshToken : originalToken.accessToken
            }`,
            body: {
              fields: {
                project: { key: 'SIM' },
                summary: 'Reviewed summary',
                issuetype: { name: 'Task' },
              },
            },
          })
        }
        const receipts = await listOrganizationAssistantActionReceipts.execute({
          principal,
          input: { organizationId, chatId, toolCallIds: [pending.call.toolCallId] },
        })
        expect(receipts.receipts[0]?.account).toMatchObject({
          credentialId: selectedCredentialId,
          displayName:
            scenario.accepted && !addsSeparateAccount ? chosenEmail : beforeOAuth.displayName,
        })
      }
    } finally {
      provider.mockRestore()
      if (addsSeparateAccount) {
        await db
          .delete(credential)
          .where(
            and(
              eq(credential.credentialGroupOptionId, option.id),
              ne(credential.id, selectedCredentialId)
            )
          )
      }
      if (scenario.mode === 'new') {
        await db
          .update(credentialGroup)
          .set({ options: group.options })
          .where(eq(credentialGroup.id, groupId))
      }
      await db
        .update(credential)
        .set(originalCredential)
        .where(eq(credential.id, selectedCredentialId))
      await db
        .update(credentialGroupEnrollment)
        .set(originalEnrollment)
        .where(eq(credentialGroupEnrollment.id, enrollmentId))
    }
  })
})
