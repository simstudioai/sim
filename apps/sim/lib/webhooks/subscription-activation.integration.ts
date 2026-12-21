/**
 * A deployed trigger whose provider never verifies its webhook, against real PostgreSQL: deploys
 * run through the real deployment outbox for every provider with an after-deploy activation, and
 * only the providers' HTTP APIs are stood in for.
 */
import { db } from '@sim/db'
import {
  credential,
  outboxEvent,
  permissions,
  user,
  webhook,
  workflow,
  workflowDeploymentOperation,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { authMock, authMockFns } from '@sim/testing/mocks/auth.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { generateId } from '@sim/utils/id'
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { encryptSecret } from '@/lib/core/security/encryption'
import { invalidateEffectiveDecryptedEnvCache } from '@/lib/environment/utils'
import {
  activateWebhookRegistrations,
  prepareWebhookRegistrationIntents,
} from '@/lib/webhooks/registration-store'
import { readWorkflowDeploymentStatus } from '@/lib/workflows/application/deployments'
import { processWorkflowDeploymentOutboxEvent } from '@/lib/workflows/deployment-outbox'
import { WORKFLOW_DEPLOYMENT_OUTBOX_EVENTS } from '@/lib/workflows/deployment-outbox-events'
import {
  admitAnyGraph,
  performActivateVersion,
  performFullDeploy,
  performFullUndeploy,
} from '@/lib/workflows/orchestration/deploy'
import { activateDeploymentOperation } from '@/lib/workflows/persistence/deployment-operations'
import { admitWorkflowState, saveAdmittedWorkflowState } from '@/lib/workflows/persistence/utils'
import type { BlockState } from '@/stores/workflows/workflow/types'

type Service = 'okta' | 'fivetran' | 'plane'

const { provider } = vi.hoisted(() => ({
  provider: {
    /** The HTTP status each service answers an activation with. */
    activationStatus: { okta: 200, fivetran: 200, plane: 200 } as Record<string, number>,
    /** The HTTP status each service answers a webhook creation with. */
    creationStatus: { okta: 200, fivetran: 200, plane: 200 } as Record<string, number>,
    /** Runs while an activation is in flight, before the service answers it. */
    duringActivation: null as (() => Promise<void>) | null,
    /** The services asked to activate a webhook, in order. */
    activationsAsked: [] as string[],
    created: 0,
    /** Times open editors were told the deployment changed. */
    editorsNotified: 0,
  },
}))

const PROVIDER_DETAIL = 'private-provider-detail'

function answerCreation(service: Service, body: Record<string, unknown>): Response {
  return Response.json(body, { status: provider.creationStatus[service] })
}

async function answerProvider(url: URL, method: string): Promise<Response> {
  const activation = async (service: Service) => {
    provider.activationsAsked.push(service)
    await provider.duringActivation?.()
    return Response.json(
      { message: PROVIDER_DETAIL, errorSummary: PROVIDER_DETAIL },
      { status: provider.activationStatus[service] }
    )
  }
  if (url.host === 'acme.okta.com') {
    if (method === 'GET') return Response.json([])
    if (url.pathname.endsWith('/lifecycle/verify')) return activation('okta')
    if (url.pathname === '/api/v1/eventHooks')
      return answerCreation('okta', { id: `okta-${++provider.created}` })
    return Response.json({})
  }
  if (url.host === 'api.fivetran.com') {
    if (method === 'PATCH') return activation('fivetran')
    if (method === 'POST')
      return answerCreation('fivetran', { data: { id: `fivetran-${++provider.created}` } })
    return Response.json({}, { status: provider.activationStatus.fivetran === 404 ? 404 : 200 })
  }
  if (method === 'PATCH') return activation('plane')
  if (url.pathname.endsWith('/regenerate/')) return Response.json({ secret_key: 'plane-secret' })
  if (method === 'POST') return answerCreation('plane', { id: `plane-${++provider.created}` })
  return new Response(null, { status: 204 })
}

vi.mock('@/lib/auth', () => authMock)

vi.mock('@/lib/core/security/input-validation.server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/core/security/input-validation.server')>()),
  secureFetchWithValidation: (url: string, options: { method: string }) =>
    answerProvider(new URL(url), options.method),
}))

const realFetch = globalThis.fetch
vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : input.toString())
  if (url.hostname !== '127.0.0.1') return answerProvider(url, init?.method ?? 'GET')
  if (url.pathname === '/api/workflow-deployed') provider.editorsNotified++
  return realFetch(input, init)
})

const ownerId = `unverified-owner-${generateId()}`
const viewerId = `unverified-viewer-${generateId()}`
const otherAdminId = `unverified-admin-${generateId()}`
const workspaceId = generateId()
const oktaCredentialId = generateId()

async function saveOktaCredential(id: string): Promise<void> {
  const { encrypted } = await encryptSecret(
    JSON.stringify({
      type: 'token_service_account',
      providerId: 'okta-service-account',
      apiToken: 'okta-token',
      domain: 'acme.okta.com',
    })
  )
  await db.insert(credential).values({
    id,
    workspaceId,
    type: 'service_account',
    displayName: id,
    providerId: 'okta-service-account',
    encryptedServiceAccountKey: encrypted,
    createdBy: ownerId,
  })
}

const TRIGGERS: Record<Service, { triggerId: string; values: Record<string, unknown> }> = {
  okta: {
    triggerId: 'okta_user_created',
    values: { triggerCredentials: oktaCredentialId },
  },
  fivetran: {
    triggerId: 'fivetran_sync_end',
    values: { apiKey: 'fivetran-key', apiSecret: 'fivetran-secret' },
  },
  plane: {
    triggerId: 'plane_webhook',
    values: {
      autoRegister: true,
      triggerApiKey: 'plane-key',
      triggerWorkspaceSlug: 'acme',
    },
  },
}

function triggerBlock(service: Service, blockId: string): BlockState {
  const { triggerId, values } = TRIGGERS[service]
  return {
    id: blockId,
    type: service,
    name: `New ${service} event`,
    position: { x: 0, y: 0 },
    enabled: true,
    triggerMode: true,
    outputs: {},
    subBlocks: {
      selectedTriggerId: { id: 'selectedTriggerId', type: 'dropdown', value: triggerId },
      ...Object.fromEntries(
        Object.entries(values).map(([id, value]) => [
          id,
          { id, type: 'short-input', value: value as string },
        ])
      ),
    },
  }
}

async function saveDraft(workflowId: string, blocks: BlockState[]): Promise<void> {
  const admitted = await admitWorkflowState(
    {
      blocks: Object.fromEntries(blocks.map((block) => [block.id, block])),
      edges: [],
      loops: {},
      parallels: {},
    },
    { subjectUserId: ownerId, workspaceId, subjectHoldsGrants: true }
  )
  await db.transaction((tx) => saveAdmittedWorkflowState(tx, workflowId, admitted))
}

async function createDraft(services: Service[]) {
  const workflowId = generateId()
  const now = new Date()
  await db.insert(workflow).values({
    id: workflowId,
    userId: ownerId,
    workspaceId,
    name: workflowId,
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
  const blocks = services.map((service) => triggerBlock(service, generateId()))
  await saveDraft(workflowId, blocks)
  return { workflowId, blockIds: blocks.map((block) => block.id) }
}

/** Deploys and lets the first attempt run, as the deploy request does. */
async function deploy(workflowId: string, userId = ownerId): Promise<string> {
  const result = await performFullDeploy({
    workflowId,
    userId,
    auditActor: { actorId: userId },
    admitDraft: admitAnyGraph,
  })
  expect(result).toMatchObject({ success: true, latestDeploymentAttempt: { status: 'active' } })
  return latestDeployEvent(workflowId)
}

async function latestDeployEvent(workflowId: string): Promise<string> {
  const [event] = await db
    .select({ id: outboxEvent.id })
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.eventType, WORKFLOW_DEPLOYMENT_OUTBOX_EVENTS.PREPARE_V2),
        sql`${outboxEvent.payload}->>'workflowId' = ${workflowId}`
      )
    )
    .orderBy(desc(outboxEvent.createdAt))
    .limit(1)
  return event.id
}

/** Runs the deployment's next attempt without waiting out its backoff. */
async function retry(eventId: string) {
  await db
    .update(outboxEvent)
    .set({ availableAt: new Date(0) })
    .where(eq(outboxEvent.id, eventId))
  return processWorkflowDeploymentOutboxEvent(eventId)
}

async function exhaustRetries(eventId: string): Promise<void> {
  let outcome = 'pending'
  for (let attempt = 0; attempt < 3; attempt++) {
    expect(outcome).toBe('pending')
    outcome = await retry(eventId)
  }
  expect(outcome).toBe('dead_letter')
}

async function liveWebhook(workflowId: string) {
  const rows = await db
    .select()
    .from(webhook)
    .where(
      and(
        eq(webhook.workflowId, workflowId),
        eq(webhook.isActive, true),
        isNull(webhook.archivedAt)
      )
    )
  expect(rows).toHaveLength(1)
  return rows[0]
}

function readStatus(workflowId: string) {
  return readWorkflowDeploymentStatus.execute({
    principal: createSessionPrincipal({ userId: viewerId }),
    input: { workflowId },
  })
}

/** What someone who can only view the workflow is told: by the deploy status, and on the block. */
async function seenByViewer(workflowId: string, blockId: string) {
  authMockFns.mockGetSession.mockResolvedValue({ user: { id: viewerId } })
  const status = await readStatus(workflowId)
  const { GET } = await import('@/app/api/webhooks/route')
  const response = await GET(
    createMockRequest(
      'GET',
      undefined,
      {},
      `http://localhost:3000/api/webhooks?workflowId=${workflowId}&blockId=${blockId}`
    ),
    { params: Promise.resolve({}) }
  )
  const { webhooks } = (await response.json()) as {
    webhooks: { webhook: { subscriptionActivationFailure: string | null } }[]
  }
  const onWorkflow = status.unverifiedTriggers.map(({ message }) => message)
  expect(status.warnings).toEqual(expect.arrayContaining(onWorkflow))
  return {
    onWorkflow,
    onBlock: webhooks.map((item) => item.webhook.subscriptionActivationFailure),
  }
}

const NOTHING = { onWorkflow: [], onBlock: [null] }

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    [ownerId, viewerId, otherAdminId].map((id) => ({
      id,
      name: 'Unverified Trigger',
      email: `${id}@unverified-trigger.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Unverified Trigger',
    ownerId,
    billedAccountUserId: ownerId,
  })
  await db.insert(permissions).values(
    [
      { userId: ownerId, permissionType: 'admin' as const },
      { userId: viewerId, permissionType: 'read' as const },
      { userId: otherAdminId, permissionType: 'admin' as const },
    ].map((grant) => ({
      ...grant,
      id: generateId(),
      entityType: 'workspace' as const,
      entityId: workspaceId,
    }))
  )
  await saveOktaCredential(oktaCredentialId)
})

afterAll(async () => {
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(inArray(user.id, [ownerId, viewerId, otherAdminId]))
  vi.unstubAllGlobals()
})

beforeEach(() => {
  provider.activationStatus = { okta: 200, fivetran: 200, plane: 200 }
  provider.creationStatus = { okta: 200, fivetran: 200, plane: 200 }
  provider.duringActivation = null
  provider.activationsAsked = []
})

describe('a trigger whose provider refuses to verify its webhook', () => {
  it.each([
    { service: 'okta', status: 400, failure: 'endpoint_rejected', fix: /webhook URL/ },
    { service: 'okta', status: 502, failure: 'provider_error', fix: /webhook URL/ },
    { service: 'fivetran', status: 401, failure: 'credential_rejected', fix: /credentials/ },
    { service: 'plane', status: 403, failure: 'permission_denied', fix: /allowed/ },
  ] as const)(
    'tells a viewer what to fix when $service answers $status, and an unchanged redeploy clears it',
    async ({ service, status, failure, fix }) => {
      const { workflowId, blockIds } = await createDraft([service])
      provider.activationStatus[service] = status

      const eventId = await deploy(workflowId)
      expect(await seenByViewer(workflowId, blockIds[0])).toEqual(NOTHING)
      await exhaustRetries(eventId)

      const seen = await seenByViewer(workflowId, blockIds[0])
      expect(seen).toEqual({
        onWorkflow: [expect.stringMatching(fix)],
        onBlock: [failure],
      })
      expect(seen.onWorkflow[0]).toMatch(new RegExp(`^New ${service} event: .* may not start`))
      const unverified = await liveWebhook(workflowId)
      expect(unverified).toMatchObject({ isActive: true, disabledReason: null, failedCount: 0 })
      expect(JSON.stringify([seen, unverified])).not.toContain(PROVIDER_DETAIL)

      const redeploy = await deploy(workflowId)
      expect(await seenByViewer(workflowId, blockIds[0])).toEqual(NOTHING)
      provider.activationStatus[service] = 200
      expect(await retry(redeploy)).toBe('completed')

      expect(await seenByViewer(workflowId, blockIds[0])).toEqual(NOTHING)
      const verified = await liveWebhook(workflowId)
      expect(verified.id).toBe(unverified.id)
      expect(verified.providerConfig).toMatchObject({ subscriptionActivationPending: false })
      expect(verified.providerConfig).not.toHaveProperty('subscriptionActivationFailure')
    }
  )

  it('never holds back the other triggers of the workflow', async () => {
    const { workflowId, blockIds } = await createDraft(['okta', 'fivetran', 'plane'])
    provider.activationStatus.okta = 500
    provider.activationStatus.fivetran = 500

    const eventId = await deploy(workflowId)

    expect(provider.activationsAsked.sort()).toEqual(['fivetran', 'okta', 'plane'])
    await exhaustRetries(eventId)
    expect(await seenByViewer(workflowId, blockIds[2])).toEqual({
      onWorkflow: [
        expect.stringContaining('New fivetran event'),
        expect.stringContaining('New okta event'),
      ],
      onBlock: [null],
    })
  })

  it('asks for new credentials when the saved ones were deleted before it could verify', async () => {
    const { workflowId, blockIds } = await createDraft(['okta'])
    const credentialId = generateId()
    await saveOktaCredential(credentialId)
    const block = triggerBlock('okta', blockIds[0])
    block.subBlocks.triggerCredentials.value = credentialId
    await saveDraft(workflowId, [block])
    provider.activationStatus.okta = 500
    const eventId = await deploy(workflowId)

    await db.delete(credential).where(eq(credential.id, credentialId))
    await exhaustRetries(eventId)

    expect((await seenByViewer(workflowId, blockIds[0])).onBlock).toEqual(['credential_rejected'])
  })

  it('never stops a redeploy when the provider no longer has the webhook and refuses another', async () => {
    const { workflowId, blockIds } = await createDraft(['fivetran'])
    provider.activationStatus.fivetran = 404
    await exhaustRetries(await deploy(workflowId))
    const planeBlock = triggerBlock('plane', generateId())
    await saveDraft(workflowId, [triggerBlock('fivetran', blockIds[0]), planeBlock])
    provider.creationStatus.fivetran = 403

    await exhaustRetries(await deploy(workflowId))

    expect((await seenByViewer(workflowId, blockIds[0])).onBlock).toEqual(['subscription_missing'])
    expect((await seenByViewer(workflowId, planeBlock.id)).onBlock).toEqual([null])
  })

  it('is reported however many triggers of the workflow are unverified', async () => {
    const { workflowId } = await createDraft(['fivetran'])
    provider.activationStatus.fivetran = 403
    await exhaustRetries(await deploy(workflowId))
    const { deploymentVersionId, registrationGeneration, providerConfig } =
      await liveWebhook(workflowId)
    await db.insert(webhook).values(
      Array.from({ length: 60 }, () => ({
        id: generateId(),
        workflowId,
        deploymentVersionId,
        registrationStatus: 'active',
        registrationGeneration,
        blockId: generateId(),
        provider: 'fivetran',
        providerConfig,
      }))
    )

    expect((await readStatus(workflowId)).unverifiedTriggers).toHaveLength(61)
  })

  it('tells two triggers apart when they read the same', async () => {
    const { workflowId, blockIds } = await createDraft(['fivetran', 'fivetran'])
    provider.activationStatus.fivetran = 403
    await exhaustRetries(await deploy(workflowId))
    await saveDraft(workflowId, [triggerBlock('okta', generateId())])

    const { unverifiedTriggers } = await readStatus(workflowId)

    expect(new Set(unverifiedTriggers.map(({ message }) => message)).size).toBe(1)
    expect(unverifiedTriggers.map(({ blockId }) => blockId).sort()).toEqual([...blockIds].sort())
  })

  it('is replaced by disabling its block and enabling it again, with the workflow live throughout', async () => {
    const { workflowId, blockIds } = await createDraft(['fivetran'])
    provider.activationStatus.fivetran = 404
    await exhaustRetries(await deploy(workflowId))
    const missing = await liveWebhook(workflowId)
    expect((await seenByViewer(workflowId, blockIds[0])).onBlock).toEqual(['subscription_missing'])
    const block = triggerBlock('fivetran', blockIds[0])

    await saveDraft(workflowId, [{ ...block, enabled: false }])
    await deploy(workflowId)
    expect((await readStatus(workflowId)).isDeployed).toBe(true)
    provider.activationStatus.fivetran = 200
    await saveDraft(workflowId, [block])
    await deploy(workflowId)

    const replacement = await liveWebhook(workflowId)
    expect(replacement.id).not.toBe(missing.id)
    expect(replacement.providerConfig).toMatchObject({ subscriptionActivationPending: false })
    expect(await seenByViewer(workflowId, blockIds[0])).toEqual(NOTHING)
  })

  it('never blames the provider for an attempt that failed before calling it', async () => {
    const { workflowId, blockIds } = await createDraft(['fivetran'])
    provider.activationStatus.fivetran = 500
    const eventId = await deploy(workflowId, otherAdminId)
    await db.delete(permissions).where(eq(permissions.userId, otherAdminId))
    invalidateEffectiveDecryptedEnvCache({ userId: otherAdminId })

    await exhaustRetries(eventId)

    expect(provider.activationsAsked).toHaveLength(1)
    expect((await seenByViewer(workflowId, blockIds[0])).onBlock).toEqual(['unverified'])
  })

  it('refreshes open editors when a retry started by hand verifies it', async () => {
    const { workflowId, blockIds } = await createDraft(['plane'])
    provider.activationStatus.plane = 403
    const eventId = await deploy(workflowId)
    await exhaustRetries(eventId)
    provider.activationStatus.plane = 200
    provider.editorsNotified = 0

    await db
      .update(outboxEvent)
      .set({ status: 'pending', attempts: 0 })
      .where(eq(outboxEvent.id, eventId))
    expect(await retry(eventId)).toBe('completed')

    expect(await seenByViewer(workflowId, blockIds[0])).toEqual(NOTHING)
    expect(provider.editorsNotified).toBe(1)
  })

  it.each([
    {
      change: 'an undeploy',
      onBlock: [],
      apply: (workflowId: string) =>
        performFullUndeploy({ workflowId, userId: ownerId, auditActor: null }),
    },
    {
      change: 'a redeploy without its block',
      onBlock: [],
      apply: async (workflowId: string) => {
        await saveDraft(workflowId, [triggerBlock('okta', generateId())])
        await deploy(workflowId)
      },
    },
    {
      change: 'a rollback to a version that was verified',
      onBlock: [null],
      apply: (workflowId: string) => {
        provider.activationStatus.plane = 200
        return performActivateVersion({
          workflowId,
          version: 1,
          userId: ownerId,
          auditActor: { actorId: ownerId },
          admitVersion: admitAnyGraph,
        })
      },
    },
  ])('is no longer reported after $change', async ({ onBlock, apply }) => {
    const { workflowId, blockIds } = await createDraft(['plane'])
    await deploy(workflowId)
    const edited = triggerBlock('plane', blockIds[0])
    edited.subBlocks.triggerApiKey.value = 'plane-key-without-access'
    await saveDraft(workflowId, [edited])
    provider.activationStatus.plane = 403
    await exhaustRetries(await deploy(workflowId))
    expect((await seenByViewer(workflowId, blockIds[0])).onWorkflow).toHaveLength(1)

    await apply(workflowId)

    expect(await seenByViewer(workflowId, blockIds[0])).toEqual({ onWorkflow: [], onBlock })
  })
})

/** A redeploy that keeps the Fivetran trigger and fails because Plane refuses a new one. */
async function failRedeploy(workflowId: string, fivetranBlockId: string): Promise<void> {
  await saveDraft(workflowId, [
    triggerBlock('fivetran', fivetranBlockId),
    triggerBlock('plane', generateId()),
  ])
  provider.creationStatus.plane = 403
  const result = await performFullDeploy({
    workflowId,
    userId: ownerId,
    auditActor: { actorId: ownerId },
    admitDraft: admitAnyGraph,
  })
  expect(result).toMatchObject({ latestDeploymentAttempt: { status: 'preparing' } })
  await exhaustRetries(await latestDeployEvent(workflowId))
}

/**
 * Makes the live version live again as a newer deployment. Its transaction calls `onLocked` once it
 * holds the webhook's row lock, and commits only when another transaction is waiting for that lock.
 */
async function goLiveAgain(workflowId: string, onLocked: () => void) {
  const live = await liveWebhook(workflowId)
  if (
    !live.blockId ||
    !live.provider ||
    !live.deploymentVersionId ||
    !live.configFingerprint ||
    live.registrationGeneration === null
  )
    throw new Error('The deploy should have registered the webhook')
  const fence = {
    workflowId,
    operationId: generateId(),
    generation: live.registrationGeneration + 1,
    deploymentVersionId: live.deploymentVersionId,
  }
  const ready = { status: 'ready', updatedAt: new Date().toISOString() }
  await db.insert(workflowDeploymentOperation).values({
    id: fence.operationId,
    workflowId,
    deploymentVersionId: fence.deploymentVersionId,
    previousActiveVersionId: fence.deploymentVersionId,
    version: 1,
    action: 'activate',
    protocolVersion: 2,
    generation: fence.generation,
    status: 'preparing',
    componentReadiness: { webhooks: ready, schedules: ready, mcp: ready },
    requestHash: generateId(),
    actorId: ownerId,
  })
  await prepareWebhookRegistrationIntents({
    fence,
    desired: [
      {
        blockId: live.blockId,
        provider: live.provider,
        path: live.path,
        routingKey: live.routingKey,
        providerConfig: {},
        configFingerprint: live.configFingerprint,
      },
    ],
  })
  await db
    .update(workflowDeploymentOperation)
    .set({ status: 'activating' })
    .where(eq(workflowDeploymentOperation.id, fence.operationId))
  return activateDeploymentOperation({
    ...fence,
    onActivateTransaction: async (tx) => {
      await activateWebhookRegistrations(tx, fence)
      onLocked()
      await vi.waitFor(
        async () => {
          const waiting = await tx.execute(
            sql`SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`
          )
          expect(waiting.length).toBeGreaterThan(0)
        },
        { timeout: 5_000, interval: 20 }
      )
    },
  })
}

describe("an old deployment's last attempt that overlaps a redeploy", () => {
  it('leaves the webhook alone once the redeploy is live', async () => {
    const { workflowId, blockIds } = await createDraft(['fivetran'])
    provider.activationStatus.fivetran = 403
    const eventId = await deploy(workflowId)
    await retry(eventId)
    await retry(eventId)
    provider.duringActivation = async () => {
      provider.duringActivation = null
      await deploy(workflowId)
    }

    expect(await retry(eventId)).toBe('dead_letter')

    expect(await seenByViewer(workflowId, blockIds[0])).toEqual(NOTHING)
    expect((await liveWebhook(workflowId)).providerConfig).toMatchObject({
      subscriptionActivationPending: true,
    })
  })

  it('leaves the webhook alone once a rollback to its version is live', async () => {
    const { workflowId, blockIds } = await createDraft(['fivetran'])
    provider.activationStatus.fivetran = 403
    const eventId = await deploy(workflowId)
    await retry(eventId)
    await retry(eventId)
    await deploy(workflowId)
    await performActivateVersion({
      workflowId,
      version: 1,
      userId: ownerId,
      auditActor: { actorId: ownerId },
      admitVersion: admitAnyGraph,
    })

    expect(await retry(eventId)).toBe('dead_letter')

    expect(await seenByViewer(workflowId, blockIds[0])).toEqual(NOTHING)
  })

  it('leaves the webhook alone when its own version goes live again while it waits to record', async () => {
    const { workflowId, blockIds } = await createDraft(['fivetran'])
    provider.activationStatus.fivetran = 403
    const eventId = await deploy(workflowId)
    await retry(eventId)
    await retry(eventId)
    let cutover: Promise<unknown> | undefined
    provider.duringActivation = async () => {
      provider.duringActivation = null
      await new Promise<void>((resolve, reject) => {
        cutover = goLiveAgain(workflowId, resolve)
        cutover.catch(reject)
      })
    }

    expect(await retry(eventId)).toBe('dead_letter')
    expect(await cutover).toMatchObject({ success: true })

    expect(await seenByViewer(workflowId, blockIds[0])).toEqual(NOTHING)
  })

  it('still records the reason when the redeploy never goes live', async () => {
    const { workflowId, blockIds } = await createDraft(['fivetran'])
    provider.activationStatus.fivetran = 403
    const eventId = await deploy(workflowId)
    await retry(eventId)
    await retry(eventId)
    await failRedeploy(workflowId, blockIds[0])

    expect(await retry(eventId)).toBe('dead_letter')

    expect((await seenByViewer(workflowId, blockIds[0])).onBlock).toEqual(['permission_denied'])
  })
})

describe('a webhook left unverified before Sim recorded why', () => {
  async function leaveUnverified() {
    const { workflowId, blockIds } = await createDraft(['fivetran'])
    provider.activationStatus.fivetran = 400
    await deploy(workflowId)
    expect(await seenByViewer(workflowId, blockIds[0])).toEqual(NOTHING)
    const { id } = await liveWebhook(workflowId)
    await db
      .update(webhook)
      .set({ updatedAt: new Date(Date.now() - 2 * 60 * 60 * 1000) })
      .where(eq(webhook.id, id))
    const reported = {
      onWorkflow: [expect.stringMatching(/^New fivetran event: .* may not start/)],
      onBlock: ['unverified'],
    }
    return { workflowId, blockId: blockIds[0], reported }
  }

  it('is reported once no retry can be running, until a redeploy the provider accepts', async () => {
    const { workflowId, blockId, reported } = await leaveUnverified()
    expect(await seenByViewer(workflowId, blockId)).toEqual(reported)

    provider.activationStatus.fivetran = 200
    await deploy(workflowId)

    expect(await seenByViewer(workflowId, blockId)).toEqual(NOTHING)
  })

  it('stays reported when a redeploy fails before going live', async () => {
    const { workflowId, blockId, reported } = await leaveUnverified()

    await failRedeploy(workflowId, blockId)

    expect(await seenByViewer(workflowId, blockId)).toEqual(reported)
  })
})
