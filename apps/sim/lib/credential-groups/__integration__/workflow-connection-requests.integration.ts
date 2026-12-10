/**
 * Workflow-facing connection status and connection requests against real PostgreSQL, real
 * workspace authorization, and the real resource policy. Only the provider token exchange is
 * faked, so a connected account is minted by the same grant persistence production uses.
 *
 * Failure modes: a workflow learning more than connected / not_connected / needs_reconnect; a
 * workspace outside the Access allowlist reading status; another organization's accounts leaking
 * in; a request without (or outside) the admin policy succeeding; a request reactivating a revoked
 * person or re-attributing an admin invitation; a later workflow's request leaving the earlier
 * workflow named for the integration it asked for; concurrent requests creating two rows; the daily
 * cap being exceeded, or skipped for an address that already has an enrollment; the cap error
 * differing by target, or a repeat for an address asked today passing once the cap is hit; a `+`
 * alias slipping in; reminders beyond the per-enrollment cap or after 30 days; a revocation racing
 * a reminder still emailing; an admin unable to turn requests off after their choices went stale;
 * saving either the request policy or Access changing the other; a request's placeholder
 * invitation being adopted as a link by a later admin invite; an admin's reinvitation leaving the
 * workflow's reminders running; the emailed link not opening the requested enrollment on the
 * connect page; the requesting workflow's name reaching the email subject, or reaching the body
 * uncleaned; a failed delivery not showing as Email failed; and an email still going out, or its
 * outcome overwriting the enrollment, after an admin reinvited.
 */
import type { WorkflowExecutionDelegatedPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  credential,
  credentialGroup,
  credentialGroupConnectionRequest,
  credentialGroupConnectionRequestPolicy,
  credentialGroupEnrollment,
  credentialGroupEnrollmentLink,
  member,
  organization,
  outboxEvent,
  resourcePolicy,
  user,
  workflow,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { sha256Hex } from '@sim/security/hash'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { enqueueOutboxEvent, processOutboxEventById } from '@/lib/core/outbox/service'
import { CREDENTIAL_GROUP_DELEGATION_AUDIENCE } from '@/lib/credential-groups/application/authorization'
import { startCredentialGroupConnect } from '@/lib/credential-groups/application/connect-target'
import {
  getOrganizationAccountConnectionStatus,
  requestOrganizationAccountConnection,
} from '@/lib/credential-groups/application/connection-requests'
import { updateOrganizationAccountWorkspaceAccess } from '@/lib/credential-groups/application/organization-access'
import { resendOrganizationAccountInvitation } from '@/lib/credential-groups/application/organization-account-management'
import {
  getOrganizationConnectionRequestPolicy,
  updateOrganizationConnectionRequestPolicy,
} from '@/lib/credential-groups/application/organization-connection-requests'
import { buildOrganizationAccountAccessPolicy } from '@/lib/credential-groups/application/workspace-access-policy'
import { connectRequestHandle } from '@/lib/credential-groups/connect-request-handle'
import { buildCredentialGroupConnectUrl } from '@/lib/credential-groups/connect-url'
import { credentialGroupConnectionRequestOutboxHandlers } from '@/lib/credential-groups/connection-request-email'
import {
  CONNECTION_REQUEST_EMAIL_EVENT,
  type ConnectionRequestEmailPayload,
} from '@/lib/credential-groups/connection-request-event'
import type { ConnectionRequestPolicy } from '@/lib/credential-groups/connection-request-policy'
import {
  authenticatePublicCredentialGroupEnrollment,
  type CredentialGroupOAuthContext,
  inviteCredentialGroupEnrollment,
} from '@/lib/credential-groups/enrollments'
import { completeCredentialGroupOAuth } from '@/lib/credential-groups/oauth'
import type { CredentialGroupOAuthAttempt } from '@/lib/credential-groups/oauth-state'
import type { CredentialGroupProvider } from '@/lib/credential-groups/providers'
import { getCredentialGroupProviderId } from '@/lib/credential-groups/providers'

const POLICY = { authorizationAppId: 'fixture-app', requiredScopes: ['read'], scopeVersion: 1 }

vi.mock('@/lib/credential-groups/scoped-availability', () => ({
  isScopedCredentialGroupsAvailable: async () => true,
}))

/**
 * The mail transport and template renderer are faked: requests are judged by the outbox events
 * they enqueue, and the email handler by what it would have sent and how it records the outcome.
 */
const mail = vi.hoisted(() => ({
  sent: [] as Array<{ to: string; subject: string }>,
  rendered: [] as Array<{ recipientEmail: string; workflowRequest?: { workflowName: string } }>,
  failWith: null as string | null,
}))

vi.mock('@/lib/messaging/email/mailer', () => ({
  sendEmail: async (input: { to: string; subject: string }) => {
    mail.sent.push({ to: input.to, subject: input.subject })
    return mail.failWith
      ? { success: false, message: mail.failWith }
      : { success: true, message: 'sent' }
  },
}))

vi.mock('@/components/emails/credential-groups/render', () => ({
  renderCredentialGroupInvitationEmail: async (input: {
    invitationLink: string
    recipientEmail: string
    workflowRequest?: { workflowName: string }
  }) => {
    mail.rendered.push(input)
    return input.invitationLink
  },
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
  adminId: string
}

const ownerId = generateId()
const workflowId = generateId()
/** The workflow whose name the email delivery suite renders. */
const namedWorkflowId = generateId()
const domain = `${generateId().slice(0, 12).toLowerCase()}.test`
const people = new Map<string, string>()
let orgA: OrgFixture
let orgB: OrgFixture
let orgC: OrgFixture
/** Organizations a single test creates for itself, removed with the shared ones. */
const ownOrganizationIds: string[] = []
const DAY_MS = 24 * 60 * 60 * 1000

const address = (label: string) => `${label}@${domain}`

async function createOrg(): Promise<OrgFixture> {
  const fixture = {
    organizationId: generateId(),
    groupId: generateId(),
    publicId: generateId(),
    workspaceId: generateId(),
    outsideWorkspaceId: generateId(),
    policyId: generateId(),
    adminId: generateId(),
  }
  await db.insert(organization).values({
    id: fixture.organizationId,
    name: 'Connection requests fixture',
    slug: fixture.organizationId,
    createdAt: new Date(),
  })
  await db.insert(user).values({
    id: fixture.adminId,
    name: 'Admin',
    email: `admin-${fixture.adminId}@${domain}`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  people.set(fixture.adminId, fixture.adminId)
  await db.insert(member).values({
    id: generateId(),
    organizationId: fixture.organizationId,
    userId: fixture.adminId,
    role: 'owner',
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
    .delete(credentialGroupConnectionRequestPolicy)
    .where(eq(credentialGroupConnectionRequestPolicy.credentialGroupId, fixture.groupId))
  if (requests)
    await db
      .insert(credentialGroupConnectionRequestPolicy)
      .values({ credentialGroupId: fixture.groupId, policy: requests })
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
function deployedRun(
  workspaceId: string,
  runWorkflowId = workflowId
): WorkflowExecutionDelegatedPrincipal {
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
      workflowId: runWorkflowId,
      principal: { kind: 'system', serviceId: 'schedule', workspaceId, workflowId: runWorkflowId },
      currentWorkflow: {
        workflowId: runWorkflowId,
        mode: 'deployment',
        deploymentVersionId: generateId(),
      },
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
  providerId = DRIVE_ID,
  runWorkflowId = workflowId
) =>
  requestOrganizationAccountConnection.execute({
    principal: deployedRun(workspaceId, runWorkflowId),
    input: { workspaceId, email, providerId },
  })

/** An organization of its own whose group offers, and whose policy allows, Drive and Calendar. */
async function createOrgOfferingCalendar() {
  const fixture = await createOrg()
  ownOrganizationIds.push(fixture.organizationId)
  const calendar = { ...DRIVE, id: 'option-calendar', provider: 'google-calendar' as const }
  const calendarId = getCredentialGroupProviderId('google-calendar')
  await db
    .update(credentialGroup)
    .set({ options: [DRIVE, calendar] })
    .where(eq(credentialGroup.id, fixture.groupId))
  await setRequestPolicy(fixture, { ...OPEN_POLICY, providers: [DRIVE_ID, calendarId] })
  return { fixture, calendarId }
}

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
  const enrollmentId = await enroll(fixture, email, { userId, status: 'completed' })
  await db.insert(credentialGroupEnrollmentLink).values({
    id: generateId(),
    enrollmentId,
    tokenHash: sha256Hex(invitationToken),
    purpose: 'email',
    expiresAt: new Date(Date.now() + 3_600_000),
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

const emailEvents = (enrollmentId: string) =>
  db
    .select({ reminder: sql<boolean | null>`(${outboxEvent.payload} ->> 'reminder')::boolean` })
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.eventType, CONNECTION_REQUEST_EMAIL_EVENT),
        sql`${outboxEvent.payload} ->> 'enrollmentId' = ${enrollmentId}`
      )
    )

/**
 * Delivers a request's first email and waits until the enrollment records it as sent. The request
 * path delivers it detached, so a send that races it would not count as a reminder.
 */
async function deliverFirstRequestEmail(enrollmentId: string) {
  const [event] = await db
    .select({ id: outboxEvent.id })
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.eventType, CONNECTION_REQUEST_EMAIL_EVENT),
        sql`${outboxEvent.payload} ->> 'enrollmentId' = ${enrollmentId}`
      )
    )
    .limit(1)
  if (!event) throw new Error('Request enqueued no email')
  await processOutboxEventById(event.id, credentialGroupConnectionRequestOutboxHandlers)
  await vi.waitFor(async () => {
    const [row] = await db
      .select({ sentAt: credentialGroupEnrollment.sentAt })
      .from(credentialGroupEnrollment)
      .where(eq(credentialGroupEnrollment.id, enrollmentId))
    expect(row?.sentAt).toBeInstanceOf(Date)
  })
}

/** Moves every logged request for this address back past the one-day windows. */
const ageRequests = (fixture: OrgFixture, email: string) =>
  db
    .update(credentialGroupConnectionRequest)
    .set({ createdAt: new Date(Date.now() - DAY_MS - 3_600_000) })
    .where(
      and(
        eq(credentialGroupConnectionRequest.credentialGroupId, fixture.groupId),
        eq(credentialGroupConnectionRequest.email, email)
      )
    )

const clearRequestLog = (fixture: OrgFixture) =>
  db
    .delete(credentialGroupConnectionRequest)
    .where(eq(credentialGroupConnectionRequest.credentialGroupId, fixture.groupId))

/**
 * Resolves once a backend in this database waits on the transaction holding `blockerPid`, so a
 * test can commit the holder mid-request. Scoped to that holder, so another suite's lock waits
 * on a shared server never satisfy it.
 */
async function waitForBlockedBy(blockerPid: number) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const waiting = await db.execute(
      sql`SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND ${blockerPid}::int = ANY(pg_blocking_pids(pid))`
    )
    if (waiting.length) return
    await sleep(25)
  }
  throw new Error('The request never waited on the held transaction')
}

async function backendPid(executor: Pick<typeof db, 'execute'>): Promise<number> {
  const [row] = await executor.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
  if (!row) throw new Error('No backend pid')
  return row.pid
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
  orgC = await createOrg()
})

afterAll(async () => {
  await db
    .delete(outboxEvent)
    .where(
      and(
        eq(outboxEvent.eventType, CONNECTION_REQUEST_EMAIL_EVENT),
        inArray(sql`${outboxEvent.payload} ->> 'workflowId'`, [workflowId, namedWorkflowId])
      )
    )
  const organizations = [
    ...[orgA, orgB, orgC].flatMap((fixture) => (fixture ? [fixture.organizationId] : [])),
    ...ownOrganizationIds,
  ]
  await deleteWorkspaceFixture(db, inArray(workspace.organizationId, organizations))
  await db.delete(organization).where(inArray(organization.id, organizations))
  await db.delete(user).where(inArray(user.id, [ownerId, ...people.values()]))
})

/** The connect URL a workflow gets for one person: the stable page, with that person's handle. */
function personConnectUrl(fixture: OrgFixture, email: string) {
  return buildCredentialGroupConnectUrl({
    publicId: fixture.publicId,
    provider: DRIVE_ID,
    requestHandle: connectRequestHandle(fixture.groupId, email),
  })
}

describe('get_connection_status', () => {
  it('reports a connected person with the credential Find Organization Account returns', async () => {
    const { credentialId } = await connectPerson(orgA, address('connected'))
    expect(await status(orgA, address('connected'))).toEqual({
      status: 'connected',
      connected: true,
      credentialId,
      connectUrl: personConnectUrl(orgA, address('connected')),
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
      connectUrl: personConnectUrl(orgA, address('stale')),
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

    for (const label of ['invited', 'failed', 'expired', 'revoked', 'nobody'])
      expect(await status(orgA, address(label))).toEqual({
        status: 'not_connected',
        connected: false,
        credentialId: null,
        connectUrl: personConnectUrl(orgA, address(label)),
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
    expect(result).toEqual({
      requested: true,
      connectUrl: personConnectUrl(orgA, address('new')),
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
    await enroll(orgA, address('known-request'))
    const known = await request(orgA, address('known-request'))
    expect(revoked).toEqual({
      requested: true,
      connectUrl: personConnectUrl(orgA, address('revoked-request')),
    })
    expect(fresh).toEqual({
      requested: true,
      connectUrl: personConnectUrl(orgA, address('fresh-request')),
    })
    expect(known).toEqual({
      requested: true,
      connectUrl: personConnectUrl(orgA, address('known-request')),
    })
    const [after] = await enrollmentsFor(orgA, address('revoked-request'))
    expect(after).toEqual(before)
    expect(after?.id).toBe(revokedId)
  })

  it('leaves an admin invitation attributed to the admin, renewing only its wait', async () => {
    await enroll(orgA, address('admin-invited'), {
      invitationExpiresAt: new Date(Date.now() - DAY_MS),
    })
    const [before] = await enrollmentsFor(orgA, address('admin-invited'))
    await request(orgA, address('admin-invited'))
    const [after] = await enrollmentsFor(orgA, address('admin-invited'))
    expect(after).toEqual({
      ...before,
      invitationExpiresAt: expect.any(Date),
      updatedAt: expect.any(Date),
    })
    expect(after).toMatchObject({ createdBy: ownerId, requestedByWorkflowId: null })
    expect(after?.invitationExpiresAt.getTime()).toBeGreaterThan(Date.now() + 6 * DAY_MS)
  })

  it('renews a request nobody answered, but never a bound or revoked enrollment', async () => {
    await request(orgA, address('renewed'))
    await enroll(orgA, address('renew-revoked'), { status: 'revoked', revokedAt: new Date() })
    const past = new Date(Date.now() - DAY_MS)
    await db
      .update(credentialGroupEnrollment)
      .set({ invitationExpiresAt: past })
      .where(
        and(
          eq(credentialGroupEnrollment.credentialGroupId, orgA.groupId),
          inArray(credentialGroupEnrollment.email, [address('renewed'), address('renew-revoked')])
        )
      )

    await request(orgA, address('renewed'))
    await request(orgA, address('renew-revoked'))

    const [renewed] = await enrollmentsFor(orgA, address('renewed'))
    const [revoked] = await enrollmentsFor(orgA, address('renew-revoked'))
    expect(renewed?.invitationExpiresAt.getTime()).toBeGreaterThan(Date.now() + 6 * DAY_MS)
    expect(revoked?.invitationExpiresAt).toEqual(past)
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

describe('request_connection input and daily limit', () => {
  beforeEach(async () => {
    await setRequestPolicy(orgA, OPEN_POLICY)
    await setRequestPolicy(orgC, { ...OPEN_POLICY, dailyLimit: 2 })
    await clearRequestLog(orgC)
  })

  it('refuses a + alias before anything about the person is read or logged', async () => {
    const alias = `alias+tag@${domain}`
    const error = await refusal(request(orgA, alias))
    expect(error.code).toBe('validation')
    expect(error.message).toContain('primary email address')
    expect(await enrollmentsFor(orgA, alias)).toEqual([])
    expect(
      await db
        .select({ id: credentialGroupConnectionRequest.id })
        .from(credentialGroupConnectionRequest)
        .where(eq(credentialGroupConnectionRequest.email, alias))
    ).toEqual([])
  })

  it('counts distinct addresses: below the limit, asking again for one already asked today is free and unlogged', async () => {
    await enroll(orgC, address('limit-existing'))
    for (let attempt = 0; attempt < 3; attempt++) await request(orgC, address('limit-existing'))
    await request(orgC, address('limit-new'))

    expect((await refusal(request(orgC, address('limit-third')))).code).toBe('conflict')
    expect(await enrollmentsFor(orgC, address('limit-third'))).toEqual([])
    const logged = await db
      .select({ email: credentialGroupConnectionRequest.email })
      .from(credentialGroupConnectionRequest)
      .where(eq(credentialGroupConnectionRequest.credentialGroupId, orgC.groupId))
    expect(logged.map((row) => row.email).sort()).toEqual(
      [address('limit-existing'), address('limit-new')].sort()
    )
  })

  it('counts only requests from the last day toward the limit', async () => {
    await request(orgC, address('window-1'))
    await request(orgC, address('window-2'))
    expect((await refusal(request(orgC, address('window-3')))).code).toBe('conflict')

    const ageAll = (ms: number) =>
      db
        .update(credentialGroupConnectionRequest)
        .set({ createdAt: new Date(Date.now() - ms) })
        .where(eq(credentialGroupConnectionRequest.credentialGroupId, orgC.groupId))
    await ageAll(DAY_MS - 60_000)
    expect((await refusal(request(orgC, address('window-3')))).code).toBe('conflict')
    await ageAll(DAY_MS + 60_000)
    await expect(request(orgC, address('window-3'))).resolves.toMatchObject({ requested: true })
    expect(await enrollmentsFor(orgC, address('window-3'))).toHaveLength(1)
  })

  it('fails the same way at the limit whatever the target, an address asked today included', async () => {
    await enroll(orgC, address('limit-known'))
    await enroll(orgC, address('limit-revoked'), { status: 'revoked', revokedAt: new Date() })
    await request(orgC, address('limit-filler-1'))
    await request(orgC, address('limit-filler-2'))
    const known = await refusal(request(orgC, address('limit-known')))
    const revoked = await refusal(request(orgC, address('limit-revoked')))
    const askedToday = await refusal(request(orgC, address('limit-filler-1')))
    const unknown = await refusal(request(orgC, address('limit-unknown')))
    for (const error of [known, revoked, askedToday])
      expect({ code: error.code, message: error.message }).toEqual({
        code: unknown.code,
        message: unknown.message,
      })
  })
})

describe('connection request emails', () => {
  beforeEach(async () => {
    await setRequestPolicy(orgA, { ...OPEN_POLICY, sendEmail: true })
  })

  it('emails a new request, then at most three reminders, each after a day without a request', async () => {
    const email = address('reminded')
    await request(orgA, email)
    const [enrollment] = await enrollmentsFor(orgA, email)
    if (!enrollment) throw new Error('Request created no enrollment')
    expect(await emailEvents(enrollment.id)).toEqual([{ reminder: null }])
    await deliverFirstRequestEmail(enrollment.id)
    await request(orgA, email)
    expect(await emailEvents(enrollment.id)).toHaveLength(1)
    for (const expected of [2, 3, 4, 4]) {
      await ageRequests(orgA, email)
      await request(orgA, email)
      expect(await emailEvents(enrollment.id)).toHaveLength(expected)
    }
    expect((await emailEvents(enrollment.id)).filter((event) => event.reminder)).toHaveLength(3)
  })

  it('sends the first email of a request created while emails were off as a request, not a reminder', async () => {
    await setRequestPolicy(orgA, OPEN_POLICY)
    const email = address('emailed-later')
    await request(orgA, email)
    const [enrollment] = await enrollmentsFor(orgA, email)
    if (!enrollment) throw new Error('Request created no enrollment')
    expect(await emailEvents(enrollment.id)).toEqual([])

    await setRequestPolicy(orgA, { ...OPEN_POLICY, sendEmail: true })
    await ageRequests(orgA, email)
    await request(orgA, email)
    expect(await emailEvents(enrollment.id)).toEqual([{ reminder: null }])
    const [after] = await enrollmentsFor(orgA, email)
    expect(after?.connectionRequestReminders).toBe(0)
  })

  it('sends no reminder once the enrollment was requested more than 30 days ago', async () => {
    const email = address('long-ago')
    await request(orgA, email)
    const [enrollment] = await enrollmentsFor(orgA, email)
    if (!enrollment) throw new Error('Request created no enrollment')
    await db
      .update(credentialGroupEnrollment)
      .set({ createdAt: new Date(Date.now() - 31 * DAY_MS) })
      .where(eq(credentialGroupEnrollment.id, enrollment.id))
    await ageRequests(orgA, email)
    await request(orgA, email)
    expect(await emailEvents(enrollment.id)).toHaveLength(1)
  })

  it("hands a requested enrollment to the admin who invites it, ending the workflow's reminders", async () => {
    const email = address('reminded-then-invited')
    await request(orgA, email)
    const [first] = await enrollmentsFor(orgA, email)
    if (!first) throw new Error('Request created no enrollment')
    await deliverFirstRequestEmail(first.id)
    await ageRequests(orgA, email)
    await request(orgA, email)
    const [requested] = await enrollmentsFor(orgA, email)
    if (!requested) throw new Error('Request created no enrollment')
    expect(requested.connectionRequestReminders).toBe(1)

    await inviteCredentialGroupEnrollment(
      { kind: 'organization', organizationId: orgA.organizationId },
      orgA.groupId,
      orgA.adminId,
      'Admin',
      email
    )
    const [invited] = await enrollmentsFor(orgA, email)
    expect(invited).toMatchObject({
      requestedByWorkflowId: null,
      connectionRequestReminders: 0,
      createdBy: orgA.adminId,
    })

    await ageRequests(orgA, email)
    await request(orgA, email)
    expect(await emailEvents(requested.id)).toHaveLength(2)
  })

  it("reminds a workflow's request when an admin sends a reminder, keeping it the workflow's", async () => {
    const email = address('admin-reminded')
    await request(orgA, email)
    const [requested] = await enrollmentsFor(orgA, email)
    if (!requested) throw new Error('Request created no enrollment')
    await deliverFirstRequestEmail(requested.id)
    await db
      .update(credentialGroupEnrollment)
      .set({ invitationExpiresAt: new Date(Date.now() - DAY_MS) })
      .where(eq(credentialGroupEnrollment.id, requested.id))

    await resendOrganizationAccountInvitation.execute({
      principal: createSessionPrincipal({ userId: orgA.adminId, sessionId: generateId() }),
      input: { organizationId: orgA.organizationId, enrollmentId: requested.id },
    })

    const events = await emailEvents(requested.id)
    expect(events).toHaveLength(2)
    expect(events).toEqual(expect.arrayContaining([{ reminder: null }, { reminder: true }]))
    const [after] = await enrollmentsFor(orgA, email)
    expect(after).toMatchObject({
      requestedByWorkflowId: workflowId,
      requestedProviderId: DRIVE_ID,
      createdBy: null,
      invitedAt: requested.invitedAt,
    })
    expect(after?.invitationExpiresAt.getTime()).toBeGreaterThan(Date.now() + 6 * DAY_MS)
    const links = await db
      .select({ id: credentialGroupEnrollmentLink.id })
      .from(credentialGroupEnrollmentLink)
      .where(eq(credentialGroupEnrollmentLink.enrollmentId, requested.id))
    expect(links).toEqual([])
  })

  it('records the latest workflow and integration together when another workflow asks', async () => {
    const { fixture, calendarId } = await createOrgOfferingCalendar()
    const email = address('second-workflow')
    const secondWorkflowId = generateId()

    await request(fixture, email)
    await request(fixture, email, fixture.workspaceId, calendarId, secondWorkflowId)

    const [after] = await enrollmentsFor(fixture, email)
    expect(after).toMatchObject({
      requestedByWorkflowId: secondWorkflowId,
      requestedProviderId: calendarId,
    })
  })

  it('sends one reminder when a workflow asks again several times at once', async () => {
    const email = address('reminded-at-once')
    await request(orgA, email)
    const [enrollment] = await enrollmentsFor(orgA, email)
    if (!enrollment) throw new Error('Request created no enrollment')
    await deliverFirstRequestEmail(enrollment.id)
    await ageRequests(orgA, email)

    const results = await Promise.allSettled(Array.from({ length: 4 }, () => request(orgA, email)))

    expect(results.every((result) => result.status === 'fulfilled')).toBe(true)
    expect(await emailEvents(enrollment.id)).toHaveLength(2)
    const [after] = await enrollmentsFor(orgA, email)
    expect(after?.connectionRequestReminders).toBe(1)
  })

  it('sends nothing when a revocation commits while the reminder is being claimed', async () => {
    const email = address('revoke-race')
    await request(orgA, email)
    const [enrollment] = await enrollmentsFor(orgA, email)
    if (!enrollment) throw new Error('Request created no enrollment')
    await ageRequests(orgA, email)

    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let markLocked = (_pid: number) => {}
    const locked = new Promise<number>((resolve) => {
      markLocked = resolve
    })
    const revocation = db.transaction(async (tx) => {
      await tx
        .update(credentialGroupEnrollment)
        .set({ status: 'revoked', revokedAt: new Date() })
        .where(eq(credentialGroupEnrollment.id, enrollment.id))
      markLocked(await backendPid(tx))
      await held
    })
    const holderPid = await locked
    const reminder = request(orgA, email)
    try {
      await waitForBlockedBy(holderPid)
    } finally {
      release()
      await revocation
    }
    expect(await reminder).toMatchObject({ requested: true })
    expect(await emailEvents(enrollment.id)).toHaveLength(1)
  })
})

describe('connection request email delivery', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(workflow).values({
      id: namedWorkflowId,
      userId: ownerId,
      workspaceId: orgA.workspaceId,
      name: `\u202Eexe.pdf\u0007  Payroll\nbot ${'x'.repeat(80)}`,
      lastSynced: now,
      createdAt: now,
      updatedAt: now,
    })
  })

  beforeEach(async () => {
    await setRequestPolicy(orgA, OPEN_POLICY)
    mail.sent.length = 0
    mail.rendered.length = 0
    mail.failWith = null
  })

  afterEach(() => {
    mail.failWith = null
  })

  /** A request by the named workflow that enqueued no email, so the test delivers it explicitly. */
  async function requestedEnrollment(label: string) {
    const email = address(label)
    await request(orgA, email, orgA.workspaceId, DRIVE_ID, namedWorkflowId)
    const [enrollment] = await enrollmentsFor(orgA, email)
    if (!enrollment) throw new Error('Request created no enrollment')
    return { email, enrollmentId: enrollment.id }
  }

  /** Queues a request email for {@link enrollmentId} in the given fixture's group, then processes it as the outbox would. */
  async function deliver(
    enrollmentId: string,
    { reminder, fixture = orgA }: { reminder?: boolean; fixture?: OrgFixture } = {}
  ) {
    const eventId = await enqueueOutboxEvent<ConnectionRequestEmailPayload>(
      db,
      CONNECTION_REQUEST_EMAIL_EVENT,
      {
        enrollmentId,
        workflowId: namedWorkflowId,
        providerName: DRIVE.label,
        connectUrl: buildCredentialGroupConnectUrl({
          publicId: fixture.publicId,
          provider: DRIVE_ID,
        }),
        ...(reminder ? { reminder } : {}),
      }
    )
    await processOutboxEventById(eventId, credentialGroupConnectionRequestOutboxHandlers)
  }

  const enrollmentRow = async (enrollmentId: string) => {
    const [row] = await db
      .select()
      .from(credentialGroupEnrollment)
      .where(eq(credentialGroupEnrollment.id, enrollmentId))
    if (!row) throw new Error('Enrollment is missing')
    return row
  }

  it('keeps the workflow name out of the subject and shows it cleaned and shortened', async () => {
    const { email, enrollmentId } = await requestedEnrollment('named-request')

    await deliver(enrollmentId)

    expect(mail.sent).toEqual([
      { to: email, subject: 'Connection requests fixture asked you to connect Google Drive' },
    ])
    const workflowName = mail.rendered.at(-1)?.workflowRequest?.workflowName ?? ''
    expect(workflowName.startsWith('exe.pdf Payroll bot xxx')).toBe(true)
    expect(workflowName).not.toMatch(/[\u202E\u0007\n]/)
    expect(workflowName.length).toBeLessThanOrEqual(61)
  })

  it('marks a reminder as one in the subject, still naming only the organization and integration', async () => {
    const { email, enrollmentId } = await requestedEnrollment('reminder-subject')

    await deliver(enrollmentId, { reminder: true })

    expect(mail.sent).toEqual([
      {
        to: email,
        subject: 'Reminder: Connection requests fixture asked you to connect Google Drive',
      },
    ])
  })

  it('records a failed delivery as Email failed and not emailed, and a later success as emailed', async () => {
    const { enrollmentId } = await requestedEnrollment('bounced-request')
    expect((await enrollmentRow(enrollmentId)).sentAt).toBeNull()

    mail.failWith = 'Mailbox unavailable'
    await deliver(enrollmentId)
    expect(await enrollmentRow(enrollmentId)).toMatchObject({
      status: 'delivery_failed',
      lastDeliveryError: 'Mailbox unavailable',
      sentAt: null,
    })

    mail.failWith = null
    await deliver(enrollmentId)
    expect(await enrollmentRow(enrollmentId)).toMatchObject({
      status: 'invited',
      lastDeliveryError: null,
      sentAt: expect.any(Date),
    })
  })

  it('still sends a request’s email, and records it, after another workflow asks for another integration', async () => {
    const { fixture, calendarId } = await createOrgOfferingCalendar()
    const email = address('later-request')
    await request(fixture, email, fixture.workspaceId, DRIVE_ID, namedWorkflowId)
    const [enrollment] = await enrollmentsFor(fixture, email)
    if (!enrollment) throw new Error('Request created no enrollment')
    await request(fixture, email, fixture.workspaceId, calendarId, generateId())

    await deliver(enrollment.id, { fixture })

    expect(mail.sent).toEqual([
      { to: email, subject: 'Connection requests fixture asked you to connect Google Drive' },
    ])
    expect(await enrollmentRow(enrollment.id)).toMatchObject({
      status: 'invited',
      lastDeliveryError: null,
      sentAt: expect.any(Date),
    })
  })

  it('sends nothing, and records nothing, once an admin has reinvited the person', async () => {
    const { email, enrollmentId } = await requestedEnrollment('reinvited-request')
    await inviteCredentialGroupEnrollment(
      { kind: 'organization', organizationId: orgA.organizationId },
      orgA.groupId,
      orgA.adminId,
      'Admin',
      email
    )
    const invited = await enrollmentRow(enrollmentId)
    mail.sent.length = 0

    mail.failWith = 'Mailbox unavailable'
    await deliver(enrollmentId)

    expect(mail.sent).toEqual([])
    expect(await enrollmentRow(enrollmentId)).toMatchObject({
      status: invited.status,
      lastDeliveryError: invited.lastDeliveryError,
      sentAt: invited.sentAt,
    })
  })
})

describe('a requested enrollment on the connect page', () => {
  beforeEach(async () => {
    await setRequestPolicy(orgA, { ...OPEN_POLICY, sendEmail: true })
  })

  it('opens the enrollment the emailed connect link names for the person at that address', async () => {
    const email = address('emailed-connect')
    await request(orgA, email)
    const [enrollment] = await enrollmentsFor(orgA, email)
    if (!enrollment) throw new Error('Request created no enrollment')
    const [event] = await db
      .select({ payload: outboxEvent.payload })
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.eventType, CONNECTION_REQUEST_EMAIL_EVENT),
          sql`${outboxEvent.payload} ->> 'enrollmentId' = ${enrollment.id}`
        )
      )
    expect(event?.payload).toMatchObject({ connectUrl: personConnectUrl(orgA, email) })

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
    const target = await startCredentialGroupConnect.execute({
      principal: createSessionPrincipal({ userId }),
      input: {
        publicId: orgA.publicId,
        provider: DRIVE_ID,
        requestHandle: connectRequestHandle(orgA.groupId, email),
      },
    })

    expect(target).toMatchObject({ kind: 'started', optionId: DRIVE.id })
    if (target.kind !== 'started') return
    await expect(
      authenticatePublicCredentialGroupEnrollment(target.invitationToken)
    ).resolves.toMatchObject({ enrollmentId: enrollment.id, userId })
  })

  it('leaves an admin invite to a requested person with only the link it emailed', async () => {
    const email = address('requested-then-invited')
    await request(orgA, email)
    const [requested] = await enrollmentsFor(orgA, email)
    if (!requested) throw new Error('Request created no enrollment')

    await inviteCredentialGroupEnrollment(
      { kind: 'organization', organizationId: orgA.organizationId },
      orgA.groupId,
      orgA.adminId,
      'Admin',
      email
    )

    const links = await db
      .select({ purpose: credentialGroupEnrollmentLink.purpose })
      .from(credentialGroupEnrollmentLink)
      .where(eq(credentialGroupEnrollmentLink.enrollmentId, requested.id))
    expect(links).toEqual([{ purpose: 'email' }])
  })
})

describe('admin connection request settings', () => {
  const admin = (fixture: OrgFixture) =>
    createSessionPrincipal({ userId: fixture.adminId, sessionId: generateId() })
  const read = (fixture: OrgFixture) =>
    getOrganizationConnectionRequestPolicy.execute({
      principal: admin(fixture),
      input: { organizationId: fixture.organizationId },
    })
  const save = (fixture: OrgFixture, revision: number, policy: ConnectionRequestPolicy) =>
    updateOrganizationConnectionRequestPolicy.execute({
      principal: admin(fixture),
      input: { organizationId: fixture.organizationId, revision, policy },
    })
  const setAccess = (fixture: OrgFixture, workspaceIds: string[]) =>
    db
      .update(resourcePolicy)
      .set({
        document: buildOrganizationAccountAccessPolicy(
          fixture.groupId,
          workspaceIds.map((workspaceId) => ({ workspaceId, access: { mode: 'all' as const } }))
        ),
      })
      .where(eq(resourcePolicy.id, fixture.policyId))
  const accessRow = (fixture: OrgFixture) =>
    db
      .select({
        document: sql<string>`${resourcePolicy.document}::text`,
        revision: resourcePolicy.revision,
      })
      .from(resourcePolicy)
      .where(eq(resourcePolicy.id, fixture.policyId))
  const requestPolicyRow = (fixture: OrgFixture) =>
    db
      .select()
      .from(credentialGroupConnectionRequestPolicy)
      .where(eq(credentialGroupConnectionRequestPolicy.credentialGroupId, fixture.groupId))
  const selected = (fixture: OrgFixture): ConnectionRequestPolicy => ({
    ...OPEN_POLICY,
    workspaces: { mode: 'selected', workspaceIds: [fixture.workspaceId] },
  })

  beforeEach(async () => {
    await setRequestPolicy(orgC, null)
    await setAccess(orgC, [orgC.workspaceId])
  })

  it('lets an admin turn requests off after a selected workspace left the Access tab', async () => {
    const saved = await save(orgC, 0, selected(orgC))
    expect((await read(orgC)).inEffect).toBe(true)
    await setAccess(orgC, [orgC.outsideWorkspaceId])

    const state = await read(orgC)
    expect(state.policy?.workspaces).toEqual({ mode: 'selected', workspaceIds: [] })
    expect(state.inEffect).toBe(false)
    const off = await save(orgC, saved.revision, { ...selected(orgC), enabled: false })
    expect(off.policy).toMatchObject({
      enabled: false,
      workspaces: { mode: 'selected', workspaceIds: [] },
    })
    expect((await refusal(save(orgC, off.revision, selected(orgC)))).code).toBe('validation')
  })

  it('refuses a member who is not an admin, and an admin of another organization, changing nothing', async () => {
    const memberId = generateId()
    await db.insert(user).values({
      id: memberId,
      name: 'Member',
      email: `member-${memberId}@${domain}`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    people.set(memberId, memberId)
    await db.insert(member).values({
      id: generateId(),
      organizationId: orgC.organizationId,
      userId: memberId,
      role: 'member',
      createdAt: new Date(),
    })
    const as = (userId: string) => createSessionPrincipal({ userId, sessionId: generateId() })
    const input = { organizationId: orgC.organizationId, revision: 0, policy: selected(orgC) }

    for (const userId of [memberId, orgA.adminId]) {
      await expect(
        updateOrganizationConnectionRequestPolicy.execute({ principal: as(userId), input })
      ).rejects.toBeInstanceOf(OrchestrationError)
      await expect(
        getOrganizationConnectionRequestPolicy.execute({
          principal: as(userId),
          input: { organizationId: orgC.organizationId },
        })
      ).rejects.toBeInstanceOf(OrchestrationError)
    }
    expect(await requestPolicyRow(orgC)).toEqual([])
  })

  it('refuses a save from a stale revision, keeping the newer policy', async () => {
    const first = await save(orgC, 0, selected(orgC))
    await save(orgC, first.revision, { ...selected(orgC), dailyLimit: 7 })

    const stale = await refusal(save(orgC, first.revision, { ...selected(orgC), dailyLimit: 9 }))
    expect(stale.code).toBe('conflict')
    expect((await read(orgC)).policy).toMatchObject({ dailyLimit: 7 })
  })

  it('leaves the Access document untouched, and Access saves leave the request policy alone', async () => {
    const accessBefore = await accessRow(orgC)
    await save(orgC, 0, selected(orgC))
    expect(await accessRow(orgC)).toEqual(accessBefore)

    const [access] = accessBefore
    if (!access) throw new Error('Access policy is missing')
    const requestsBefore = await requestPolicyRow(orgC)
    await updateOrganizationAccountWorkspaceAccess.execute({
      principal: admin(orgC),
      input: {
        organizationId: orgC.organizationId,
        revision: access.revision,
        grants: [orgC.workspaceId, orgC.outsideWorkspaceId].map((workspaceId) => ({
          workspaceId,
          access: { mode: 'all' as const },
        })),
      },
    })
    expect((await accessRow(orgC))[0]?.revision).toBe(access.revision + 1)
    expect(await requestPolicyRow(orgC)).toEqual(requestsBefore)
  })
})
