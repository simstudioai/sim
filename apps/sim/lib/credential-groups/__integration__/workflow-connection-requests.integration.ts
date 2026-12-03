/**
 * Workflow-facing connection status and connection requests against real PostgreSQL, real
 * workspace authorization, and the real resource policy. Only the provider token exchange is
 * faked, so a connected account is minted by the same grant persistence production uses.
 *
 * Failure modes: a workflow learning more than connected / not_connected / needs_reconnect; a
 * workspace outside the Access allowlist reading status; another organization's accounts leaking
 * in; a request without (or outside) the admin policy succeeding; a request reactivating a
 * revoked person or re-attributing an admin invitation; concurrent requests creating two rows;
 * the daily cap being exceeded; per-person outcomes being distinguishable from the result.
 */
import type { WorkflowExecutionDelegatedPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  member,
  organization,
  resourcePolicy,
  user,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { sha256Hex } from '@sim/security/hash'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, isNotNull } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { CREDENTIAL_GROUP_DELEGATION_AUDIENCE } from '@/lib/credential-groups/application/authorization'
import {
  getOrganizationAccountConnectionStatus,
  requestOrganizationAccountConnection,
} from '@/lib/credential-groups/application/connection-requests'
import { buildOrganizationAccountAccessPolicy } from '@/lib/credential-groups/application/workspace-access-policy'
import type { ConnectionRequestPolicy } from '@/lib/credential-groups/connection-request-policy'
import type { CredentialGroupOAuthContext } from '@/lib/credential-groups/enrollments'
import { completeCredentialGroupOAuth } from '@/lib/credential-groups/oauth'
import type { CredentialGroupOAuthAttempt } from '@/lib/credential-groups/oauth-state'
import type { CredentialGroupProvider } from '@/lib/credential-groups/providers'
import { getCredentialGroupProviderId } from '@/lib/credential-groups/providers'

const POLICY = { authorizationAppId: 'fixture-app', requiredScopes: ['read'], scopeVersion: 1 }

vi.mock('@/lib/credential-groups/scoped-availability', () => ({
  isScopedCredentialGroupsAvailable: async () => true,
}))

vi.mock('@/lib/credential-groups/provider-registry', async (importOriginal) => {
  const { getCredentialGroupProviderId: providerIdOf } = await import(
    '@/lib/credential-groups/providers'
  )
  return {
    ...(await importOriginal<typeof import('@/lib/credential-groups/provider-registry')>()),
    getCredentialGroupProviderAdapter: (provider: CredentialGroupProvider) => {
      const policy = { ...POLICY, provider, providerId: providerIdOf(provider) }
      return {
        provider,
        requiresRefreshToken: false,
        getPolicy: async () => policy,
        exchangeAndVerify: async ({ code }: { code: string }) => ({
          providerId: policy.providerId,
          providerSubjectId: code,
          providerTenantId: null,
          displayName: code,
          metadata: { email: code },
          accessToken: `token-for-${code}`,
          grantedScopes: POLICY.requiredScopes,
          accessTokenExpiresAt: null,
          refreshTokenExpiresAt: null,
        }),
      }
    },
  }
})

const DRIVE = {
  id: 'option-drive',
  provider: 'google-drive' as const,
  label: 'Google Drive',
  ...POLICY,
  required: false,
  status: 'active' as const,
}
const DRIVE_ID = getCredentialGroupProviderId('google-drive')

interface OrgFixture {
  organizationId: string
  groupId: string
  publicId: string
  workspaceId: string
  outsideWorkspaceId: string
  policyId: string
}

const ownerId = generateId()
const workflowId = generateId()
const domain = `${generateId().slice(0, 12).toLowerCase()}.test`
const people = new Map<string, string>()
let orgA: OrgFixture
let orgB: OrgFixture

const address = (label: string) => `${label}@${domain}`

async function createOrg(): Promise<OrgFixture> {
  const fixture = {
    organizationId: generateId(),
    groupId: generateId(),
    publicId: generateId(),
    workspaceId: generateId(),
    outsideWorkspaceId: generateId(),
    policyId: generateId(),
  }
  await db.insert(organization).values({
    id: fixture.organizationId,
    name: 'Connection requests fixture',
    slug: fixture.organizationId,
    createdAt: new Date(),
  })
  await insertWorkspaceFixture(
    db,
    [fixture.workspaceId, fixture.outsideWorkspaceId].map((id) => ({
      id,
      name: 'Fixture workspace',
      ownerId,
      billedAccountUserId: ownerId,
      organizationId: fixture.organizationId,
    }))
  )
  await db.insert(credentialGroup).values({
    id: fixture.groupId,
    organizationId: fixture.organizationId,
    publicId: fixture.publicId,
    name: 'Connected accounts',
    options: [DRIVE],
  })
  await db.insert(resourcePolicy).values({
    id: fixture.policyId,
    organizationId: fixture.organizationId,
    resourceType: 'credential_group',
    resourceId: fixture.groupId,
    document: buildOrganizationAccountAccessPolicy(fixture.groupId, [
      { workspaceId: fixture.workspaceId, access: { mode: 'all' } },
    ]),
  })
  return fixture
}

async function setRequestPolicy(fixture: OrgFixture, requests: ConnectionRequestPolicy | null) {
  await db
    .update(resourcePolicy)
    .set({
      document: buildOrganizationAccountAccessPolicy(
        fixture.groupId,
        [{ workspaceId: fixture.workspaceId, access: { mode: 'all' } }],
        requests
      ),
    })
    .where(eq(resourcePolicy.id, fixture.policyId))
}

const OPEN_POLICY: ConnectionRequestPolicy = {
  enabled: true,
  workspaces: { mode: 'all' },
  emailDomains: [domain],
  providers: [DRIVE_ID],
  dailyLimit: 50,
  sendEmail: false,
}

/** An actorless deployed run: no subject, so no role check stands between it and the policy. */
function deployedRun(workspaceId: string): WorkflowExecutionDelegatedPrincipal {
  const issuedAt = new Date(Date.now() - 1000)
  return {
    kind: 'delegated',
    serviceId: 'executor',
    workspaceId,
    delegationId: generateId(),
    audience: CREDENTIAL_GROUP_DELEGATION_AUDIENCE,
    issuedAt,
    expiresAt: new Date(issuedAt.getTime() + 60_000),
    delegationContext: {
      kind: 'workflow_execution',
      workflowId,
      principal: { kind: 'system', serviceId: 'schedule', workspaceId, workflowId },
      currentWorkflow: { workflowId, mode: 'deployment', deploymentVersionId: generateId() },
    },
  }
}

const status = (fixture: OrgFixture, email: string, workspaceId = fixture.workspaceId) =>
  getOrganizationAccountConnectionStatus.execute({
    principal: deployedRun(workspaceId),
    input: { workspaceId, email, providerId: DRIVE_ID },
  })

const request = (
  fixture: OrgFixture,
  email: string,
  workspaceId = fixture.workspaceId,
  providerId = DRIVE_ID
) =>
  requestOrganizationAccountConnection.execute({
    principal: deployedRun(workspaceId),
    input: { workspaceId, email, providerId },
  })

async function refusal(result: Promise<unknown>) {
  const error = await result.then(
    () => null,
    (caught: unknown) => caught
  )
  expect(error).toBeInstanceOf(OrchestrationError)
  return error as OrchestrationError
}

async function enroll(
  fixture: OrgFixture,
  email: string,
  values: Partial<typeof credentialGroupEnrollment.$inferInsert> = {}
) {
  const id = generateId()
  await db.insert(credentialGroupEnrollment).values({
    id,
    credentialGroupId: fixture.groupId,
    email,
    status: 'invited',
    invitationTokenHash: sha256Hex(generateId()),
    invitationExpiresAt: new Date(Date.now() + 3_600_000),
    invitedAt: new Date(),
    createdBy: ownerId,
    ...values,
  })
  return id
}

/** Binds a person and connects a Drive account through the real grant persistence. */
async function connectPerson(fixture: OrgFixture, email: string) {
  const userId = generateId()
  people.set(email, userId)
  await db.insert(user).values({
    id: userId,
    name: email,
    email,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await db.insert(member).values({
    id: generateId(),
    organizationId: fixture.organizationId,
    userId,
    role: 'member',
    createdAt: new Date(),
  })
  const invitationToken = generateId()
  const enrollmentId = await enroll(fixture, email, {
    userId,
    status: 'completed',
    invitationTokenHash: sha256Hex(invitationToken),
  })
  const context: CredentialGroupOAuthContext = {
    enrollmentId,
    credentialGroupId: fixture.groupId,
    credentialGroupName: 'Connected accounts',
    organizationId: fixture.organizationId,
    workspaceName: 'Fixture',
    workspaceOwnerId: null,
    credentialOwnerId: userId,
    email,
    enrollmentStatus: 'completed',
    option: DRIVE,
    options: [DRIVE],
  }
  const attempt: CredentialGroupOAuthAttempt = {
    userId,
    state: generateId(),
    provider: 'google-drive',
    nonceHash: 'nonce',
    organizationId: fixture.organizationId,
    email,
    enrollmentId,
    credentialGroupId: fixture.groupId,
    optionId: DRIVE.id,
    authorizationAppId: POLICY.authorizationAppId,
    scopeVersion: POLICY.scopeVersion,
    requiredScopes: POLICY.requiredScopes,
    redirectUri: 'https://sim.test/callback',
    invitationToken,
    createdAt: Date.now(),
    connectionIntent: { kind: 'create' },
  }
  const { credentialId } = await completeCredentialGroupOAuth(context, attempt, `${email}-drive`)
  return { enrollmentId, credentialId }
}

const enrollmentsFor = (fixture: OrgFixture, email: string) =>
  db
    .select()
    .from(credentialGroupEnrollment)
    .where(
      and(
        eq(credentialGroupEnrollment.credentialGroupId, fixture.groupId),
        eq(credentialGroupEnrollment.email, email)
      )
    )

beforeAll(async () => {
  await db.insert(user).values({
    id: ownerId,
    name: 'Owner',
    email: `owner-${ownerId}@${domain}`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  orgA = await createOrg()
  orgB = await createOrg()
})

afterAll(async () => {
  const organizations = [orgA, orgB].flatMap((fixture) => (fixture ? [fixture.organizationId] : []))
  await deleteWorkspaceFixture(db, inArray(workspace.organizationId, organizations))
  await db.delete(organization).where(inArray(organization.id, organizations))
  await db.delete(user).where(inArray(user.id, [ownerId, ...people.values()]))
})

describe('get_connection_status', () => {
  const connectUrl = () =>
    `http://localhost:3000/credential-groups/${orgA.publicId}/connect?provider=${DRIVE_ID}`

  it('reports a connected person with the credential Find Organization Account returns', async () => {
    const { credentialId } = await connectPerson(orgA, address('connected'))
    expect(await status(orgA, address('connected'))).toEqual({
      status: 'connected',
      connected: true,
      credentialId,
      provider: DRIVE_ID,
      connectUrl: connectUrl(),
    })
  })

  it('reports needs_reconnect, without a credential, when the account needs reauthorization', async () => {
    const { credentialId } = await connectPerson(orgA, address('stale'))
    await db
      .update(credential)
      .set({ managedOauthStatus: 'needs_reauth' })
      .where(eq(credential.id, credentialId))
    expect(await status(orgA, address('stale'))).toEqual({
      status: 'needs_reconnect',
      connected: false,
      credentialId: null,
      provider: DRIVE_ID,
      connectUrl: connectUrl(),
    })
  })

  it('collapses invited, failed, revoked, expired and unknown people into one identical answer', async () => {
    await enroll(orgA, address('invited'))
    await enroll(orgA, address('failed'), { status: 'delivery_failed' })
    await enroll(orgA, address('expired'), { invitationExpiresAt: new Date(Date.now() - 1000) })
    const revoked = await connectPerson(orgA, address('revoked'))
    await db
      .update(credentialGroupEnrollment)
      .set({ status: 'revoked', revokedAt: new Date() })
      .where(eq(credentialGroupEnrollment.id, revoked.enrollmentId))

    const answers = await Promise.all(
      ['invited', 'failed', 'expired', 'revoked', 'nobody'].map((label) =>
        status(orgA, address(label))
      )
    )
    for (const answer of answers)
      expect(answer).toEqual({
        status: 'not_connected',
        connected: false,
        credentialId: null,
        provider: DRIVE_ID,
        connectUrl: connectUrl(),
      })
  })

  it('refuses a workspace that is not on the Access allowlist', async () => {
    const error = await refusal(status(orgA, address('connected'), orgA.outsideWorkspaceId))
    expect(error.code).toBe('forbidden')
  })

  it("never reports another organization's connected account", async () => {
    await connectPerson(orgB, address('other-org'))
    expect(await status(orgB, address('other-org'))).toMatchObject({ status: 'connected' })
    expect(await status(orgA, address('other-org'))).toMatchObject({
      status: 'not_connected',
      credentialId: null,
    })
  })
})

describe('request_connection', () => {
  beforeEach(async () => {
    await setRequestPolicy(orgA, OPEN_POLICY)
  })

  it('is refused while no policy was saved, or the saved policy is off', async () => {
    await setRequestPolicy(orgA, null)
    expect((await refusal(request(orgA, address('absent')))).code).toBe('forbidden')
    await setRequestPolicy(orgA, { ...OPEN_POLICY, enabled: false })
    expect((await refusal(request(orgA, address('absent')))).code).toBe('forbidden')
    expect(await enrollmentsFor(orgA, address('absent'))).toEqual([])
  })

  it('is refused for a domain, integration or workspace outside the policy', async () => {
    expect((await refusal(request(orgA, `someone@other-${domain}`))).message).toContain(
      'not allowed'
    )
    await setRequestPolicy(orgA, { ...OPEN_POLICY, providers: ['github-repositories'] })
    expect((await refusal(request(orgA, address('wrong-provider')))).code).toBe('forbidden')
    await setRequestPolicy(orgA, {
      ...OPEN_POLICY,
      workspaces: { mode: 'selected', workspaceIds: [orgA.outsideWorkspaceId] },
    })
    expect((await refusal(request(orgA, address('wrong-workspace')))).code).toBe('forbidden')
    expect(
      await db
        .select({ id: credentialGroupEnrollment.id })
        .from(credentialGroupEnrollment)
        .where(
          inArray(credentialGroupEnrollment.email, [
            `someone@other-${domain}`,
            address('wrong-provider'),
            address('wrong-workspace'),
          ])
        )
    ).toEqual([])
  })

  it('creates one unattributed invited enrollment that names the requesting workflow', async () => {
    const result = await request(orgA, address('new'))
    expect({ requested: result.requested, connectUrl: result.connectUrl }).toEqual({
      requested: true,
      connectUrl: `http://localhost:3000/credential-groups/${orgA.publicId}/connect?provider=${DRIVE_ID}`,
    })
    expect(await enrollmentsFor(orgA, address('new'))).toEqual([
      expect.objectContaining({
        status: 'invited',
        createdBy: null,
        userId: null,
        requestedByWorkflowId: workflowId,
      }),
    ])
  })

  it('never reactivates a revoked person and answers exactly as for anyone else', async () => {
    const revokedId = await enroll(orgA, address('revoked-request'), {
      status: 'revoked',
      revokedAt: new Date(),
    })
    const [before] = await enrollmentsFor(orgA, address('revoked-request'))
    const revoked = await request(orgA, address('revoked-request'))
    const fresh = await request(orgA, address('fresh-request'))
    expect({ requested: revoked.requested, connectUrl: revoked.connectUrl }).toEqual({
      requested: fresh.requested,
      connectUrl: fresh.connectUrl,
    })
    const [after] = await enrollmentsFor(orgA, address('revoked-request'))
    expect(after).toEqual(before)
    expect(after?.id).toBe(revokedId)
  })

  it('leaves an admin invitation attributed to the admin', async () => {
    await enroll(orgA, address('admin-invited'))
    const [before] = await enrollmentsFor(orgA, address('admin-invited'))
    await request(orgA, address('admin-invited'))
    const [after] = await enrollmentsFor(orgA, address('admin-invited'))
    expect(after).toEqual(before)
    expect(after).toMatchObject({ createdBy: ownerId, requestedByWorkflowId: null })
  })

  it('creates a single enrollment when the same person is requested concurrently', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => request(orgA, address('concurrent')))
    )
    expect(results.every((result) => result.status === 'fulfilled')).toBe(true)
    expect(await enrollmentsFor(orgA, address('concurrent'))).toHaveLength(1)
  })

  it('stops creating requests at the daily limit, even under concurrency', async () => {
    await setRequestPolicy(orgB, { ...OPEN_POLICY, dailyLimit: 2 })
    const results = await Promise.allSettled(
      ['cap-1', 'cap-2', 'cap-3', 'cap-4'].map((label) => request(orgB, address(label)))
    )
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(2)
    const created = await db
      .select({ id: credentialGroupEnrollment.id })
      .from(credentialGroupEnrollment)
      .where(
        and(
          eq(credentialGroupEnrollment.credentialGroupId, orgB.groupId),
          isNotNull(credentialGroupEnrollment.requestedByWorkflowId)
        )
      )
      .then((rows) => rows.length)
    expect(created).toBe(2)
    expect((await refusal(request(orgB, address('cap-5')))).code).toBe('conflict')
  })
})
