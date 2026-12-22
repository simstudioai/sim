/**
 * A redeploy that replaces a trigger's provider subscription, against real PostgreSQL and through
 * the webhook route: events the old subscription already sent still run the workflow for a short
 * time, each event runs it once, and the old secret stops working when the grace period, the
 * deployment or the trigger ends.
 */
import { db } from '@sim/db'
import {
  asyncJobs,
  permissions,
  user,
  webhook,
  workflow,
  workflowDeploymentOperation,
  workflowDeploymentVersion,
  workflowExecutionLogs,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { hmacSha256Hex } from '@sim/security/hmac'
import { createRouteContext } from '@sim/testing/helpers/http'
import { authMock, authMockFns } from '@sim/testing/mocks/auth.mock'
import { generateId } from '@sim/utils/id'
import { toRecord } from '@sim/utils/object'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { getSubscriptionScope } from '@/lib/webhooks/provider-subscriptions'
import {
  activateWebhookRegistrations,
  checkpointWebhookCandidate,
  prepareWebhookRegistrationIntents,
} from '@/lib/webhooks/registration-store'
import { undeployWorkflow } from '@/lib/workflows/persistence/utils'
import { GET as getWebhook, PATCH as patchWebhook } from '@/app/api/webhooks/[id]/route'
import { GET as listWebhooks } from '@/app/api/webhooks/route'
import { POST } from '@/app/api/webhooks/trigger/[path]/route'

vi.mock('@/lib/auth', () => authMock)

const owner = `replaced-registration-owner-${generateId()}`
const workspaceId = generateId()
const OLD_SECRET = 'old-registration-secret'
const NEW_SECRET = 'new-registration-secret'
const THIRD_SECRET = 'third-registration-secret'
const GRACE_MS = 5 * 60 * 1000

interface Source {
  blockType: string
  provider: string
  providerConfig: Record<string, string>
  /** The signed delivery of event `event`; each subscription's copy has its own delivery id. */
  request: (
    secret: string,
    event: string,
    deliveryId: string
  ) => { headers: Record<string, string>; body: string }
}

const gitlab: Source = {
  blockType: 'gitlab',
  provider: 'gitlab',
  providerConfig: { triggerId: 'gitlab_webhook', projectId: '1' },
  request: (secret, event, deliveryId) => ({
    headers: {
      'x-gitlab-event': 'Push Hook',
      'x-gitlab-token': secret,
      'x-gitlab-event-uuid': deliveryId,
    },
    body: JSON.stringify({
      object_kind: 'push',
      project: { id: 1 },
      ref: 'refs/heads/main',
      checkout_sha: event,
    }),
  }),
}

const linear: Source = {
  blockType: 'linear_v2',
  provider: 'linear',
  providerConfig: { triggerId: 'linear_issue_updated_v2', apiKey: 'key', teamId: 'team-1' },
  request: (secret, event, deliveryId) => {
    const body = JSON.stringify({
      type: 'Issue',
      action: 'update',
      createdAt: `payload-time-of-${secret}`,
      data: { id: event },
      webhookId: `webhook-of-${secret}`,
      webhookTimestamp: Date.now(),
    })
    return {
      headers: { 'linear-delivery': deliveryId, 'linear-signature': hmacSha256Hex(body, secret) },
      body,
    }
  },
}

const fivetran: Source = {
  blockType: 'fivetran',
  provider: 'fivetran',
  providerConfig: { triggerId: 'fivetran_sync_end', apiKey: 'key', triggerGroupId: 'group-1' },
  request: (secret, event) => {
    const body = JSON.stringify({
      event: 'sync_end',
      created: '2026-01-01T00:00:00.000Z',
      connector_id: 'connection-1',
      sync_id: event,
      data: { status: 'SUCCESSFUL' },
    })
    return { headers: { 'x-fivetran-signature-256': hmacSha256Hex(body, secret) }, body }
  },
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: owner,
    name: 'Replaced Registration',
    email: `${owner}@replaced-registration.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Replaced Registration',
    ownerId: owner,
    billedAccountUserId: owner,
  })
  await db.insert(permissions).values({
    id: generateId(),
    entityType: 'workspace',
    entityId: workspaceId,
    userId: owner,
    permissionType: 'admin',
  })
})

afterEach(() => {
  vi.useRealTimers()
})

afterAll(async () => {
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(eq(user.id, owner))
})

function deployedState(source: Source, blockId: string | null) {
  const block = (id: string, type: string) => ({
    id,
    type,
    name: id,
    enabled: true,
    position: { x: 0, y: 0 },
    outputs: {},
    subBlocks:
      type === 'response'
        ? {
            dataMode: { id: 'dataMode', type: 'dropdown', value: 'json' },
            data: { id: 'data', type: 'code', value: '{}' },
            status: { id: 'status', type: 'short-input', value: '200' },
          }
        : {
            selectedTriggerId: {
              id: 'selectedTriggerId',
              type: 'dropdown',
              value: source.providerConfig.triggerId,
            },
          },
    ...(type === 'response' ? {} : { triggerMode: true }),
  })
  return {
    blocks: {
      ...(blockId ? { [blockId]: block(blockId, source.blockType) } : {}),
      respond: block('respond', 'response'),
    },
    edges: blockId ? [{ id: 'edge', source: blockId, target: 'respond' }] : [],
    loops: {},
    parallels: {},
  }
}

async function createDeployment(source = gitlab) {
  const workflowId = generateId()
  const path = `replaced-${generateId()}`
  const now = new Date()
  await db.insert(workflow).values({
    id: workflowId,
    userId: owner,
    workspaceId,
    name: workflowId,
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
  let generation = 0
  let activeVersionId: string | null = null

  /**
   * Cuts over to a new version. `secret` is what the provider issued for its trigger: the one
   * already live keeps that registration, any other replaces it, and null removes the trigger.
   */
  const deploy = async (secret: string | null, settings = {}): Promise<void> => {
    generation += 1
    const versionId = generateId()
    const fence = {
      workflowId,
      operationId: generateId(),
      generation,
      deploymentVersionId: versionId,
    }
    await db.insert(workflowDeploymentVersion).values({
      id: versionId,
      workflowId,
      version: generation,
      isActive: false,
      state: deployedState(source, secret ? 'trigger' : null),
    })
    await db.insert(workflowDeploymentOperation).values({
      id: fence.operationId,
      workflowId,
      deploymentVersionId: versionId,
      previousActiveVersionId: activeVersionId,
      version: generation,
      action: 'deploy',
      protocolVersion: 2,
      generation,
      status: 'preparing',
      requestHash: generateId(),
      actorId: owner,
    })
    const providerConfig = { ...source.providerConfig, ...settings }
    const { candidates } = await prepareWebhookRegistrationIntents({
      fence,
      desired: secret
        ? [
            {
              blockId: 'trigger',
              provider: source.provider,
              path,
              routingKey: null,
              providerConfig,
              configFingerprint: `settings-of-${secret}`,
            },
          ]
        : [],
    })
    for (const { row } of candidates) {
      await checkpointWebhookCandidate({
        fence,
        webhookId: row.id,
        providerConfig: {
          ...providerConfig,
          externalId: row.id,
          webhookSecret: secret,
          subscriptionScope: getSubscriptionScope(source.provider, providerConfig),
        },
      })
    }
    await db.transaction(async (tx) => {
      await tx
        .update(workflowDeploymentVersion)
        .set({ isActive: sql`${workflowDeploymentVersion.id} = ${versionId}` })
        .where(eq(workflowDeploymentVersion.workflowId, workflowId))
      await tx.update(workflow).set({ isDeployed: true }).where(eq(workflow.id, workflowId))
      await tx
        .update(workflowDeploymentOperation)
        .set({ status: 'active' })
        .where(eq(workflowDeploymentOperation.id, fence.operationId))
      await activateWebhookRegistrations(tx, fence)
    })
    activeVersionId = versionId
  }

  /** What the deployment does right after the cutover: the replaced rows go. */
  const cleanUpReplaced = async () => {
    const deleted = await db
      .delete(webhook)
      .where(and(eq(webhook.workflowId, workflowId), eq(webhook.registrationStatus, 'retired')))
      .returning({ id: webhook.id })
    expect(deleted).toHaveLength(1)
  }

  const undeploy = async () => {
    expect(await undeployWorkflow({ workflowId })).toEqual({ success: true })
    activeVersionId = null
  }

  const deliver = async (secret: string, event: string, deliveryId = generateId()) => {
    const { headers, body } = source.request(secret, event, deliveryId)
    const request = new NextRequest(`https://test.sim.ai/api/webhooks/trigger/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body,
    })
    return (await POST(request, createRouteContext({ path }))).status
  }

  const liveWebhook = async () => {
    const [live] = await db
      .select()
      .from(webhook)
      .where(and(eq(webhook.workflowId, workflowId), eq(webhook.registrationStatus, 'active')))
    return live
  }

  /** How many runs the deliveries so far started, once every one of them has settled. */
  const countRuns = async () => {
    await vi.waitFor(
      async () => {
        const unsettled = await db
          .select({ id: asyncJobs.id })
          .from(asyncJobs)
          .where(
            and(
              sql`${asyncJobs.metadata} ->> 'workflowId' = ${workflowId}`,
              isNull(asyncJobs.completedAt)
            )
          )
        expect(unsettled).toEqual([])
      },
      { timeout: 20_000, interval: 50 }
    )
    const runs = await db
      .select({ id: workflowExecutionLogs.id })
      .from(workflowExecutionLogs)
      .where(eq(workflowExecutionLogs.workflowId, workflowId))
    return runs.length
  }

  return { workflowId, deploy, cleanUpReplaced, undeploy, deliver, liveWebhook, countRuns }
}

describe('events of a subscription a redeploy replaced', () => {
  it('run the workflow shortly after the redeploy, though the old registration is gone', async () => {
    const { deploy, cleanUpReplaced, deliver, countRuns } = await createDeployment()
    await deploy(OLD_SECRET)
    await deploy(NEW_SECRET)
    await cleanUpReplaced()

    expect(await deliver(OLD_SECRET, 'a')).toBe(200)
    expect(await countRuns()).toBe(1)
    expect(await deliver('never-issued', 'b')).toBe(401)
  })

  it.each([
    ['GitLab, the old subscription first', gitlab, [OLD_SECRET, NEW_SECRET]],
    ['GitLab, the new subscription first', gitlab, [NEW_SECRET, OLD_SECRET]],
    ['Linear, the old subscription first', linear, [OLD_SECRET, NEW_SECRET]],
    ['Linear, the new subscription first', linear, [NEW_SECRET, OLD_SECRET]],
    ['Fivetran, the old subscription first', fivetran, [OLD_SECRET, NEW_SECRET]],
    ['Fivetran, the new subscription first', fivetran, [NEW_SECRET, OLD_SECRET]],
  ])('run once when both subscriptions send them: %s', async (_label, source, secrets) => {
    const { deploy, deliver, countRuns } = await createDeployment(source)
    await deploy(OLD_SECRET)
    await deploy(NEW_SECRET)

    for (const secret of secrets) expect(await deliver(secret, 'a')).toBe(200)
    expect(await countRuns()).toBe(1)
  })

  it('do not run again when a delivery that ran before the redeploy is retried', async () => {
    const { deploy, deliver, countRuns } = await createDeployment()
    await deploy(OLD_SECRET)
    expect(await deliver(OLD_SECRET, 'a', 'delivery-1')).toBe(200)
    expect(await countRuns()).toBe(1)

    await deploy(NEW_SECRET)
    expect(await deliver(OLD_SECRET, 'a', 'delivery-1')).toBe(200)
    expect(await deliver(NEW_SECRET, 'b')).toBe(200)
    expect(await countRuns()).toBe(2)
  })

  it('run once across two redeploys in a row', async () => {
    const { deploy, deliver, countRuns } = await createDeployment()
    await deploy(OLD_SECRET)
    await deploy(NEW_SECRET)
    expect(await deliver(OLD_SECRET, 'a')).toBe(200)
    expect(await countRuns()).toBe(1)

    await deploy(THIRD_SECRET)
    expect(await deliver(NEW_SECRET, 'a')).toBe(200)
    expect(await deliver(THIRD_SECRET, 'a')).toBe(200)
    expect(await deliver(THIRD_SECRET, 'b')).toBe(200)
    expect(await countRuns()).toBe(2)
  })

  it('never cost the live subscription an event of its own that looks the same', async () => {
    const { deploy, deliver, countRuns } = await createDeployment()
    await deploy(OLD_SECRET)
    await deploy(NEW_SECRET)
    expect(await deliver(NEW_SECRET, 'a')).toBe(200)
    expect(await deliver(NEW_SECRET, 'a')).toBe(200)
    expect(await countRuns()).toBe(2)
  })
})

describe('the secret of a subscription a redeploy replaced', () => {
  it('stops working when the grace period ends', async () => {
    const { deploy, deliver } = await createDeployment()
    await deploy(OLD_SECRET)
    await deploy(NEW_SECRET)

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + GRACE_MS })
    expect(await deliver(OLD_SECRET, 'a')).toBe(401)
    expect(await deliver(NEW_SECRET, 'a')).toBe(200)
  })

  it.each([
    ['GitLab project', gitlab, { projectId: '2' }],
    ['Linear team', linear, { teamId: 'team-2' }],
    ['Fivetran group', fivetran, { triggerGroupId: 'group-2' }],
  ])('is not kept when the redeploy changes the %s', async (_label, source, settings) => {
    const { deploy, deliver } = await createDeployment(source)
    await deploy(OLD_SECRET)
    await deploy(NEW_SECRET, settings)
    expect(await deliver(OLD_SECRET, 'a')).toBe(401)
    expect(await deliver(NEW_SECRET, 'a')).toBe(200)
  })

  it('is erased when a later deploy keeps the registration', async () => {
    const { deploy, liveWebhook } = await createDeployment()
    await deploy(OLD_SECRET)
    await deploy(NEW_SECRET)
    const replacement = await liveWebhook()
    expect(replacement.providerConfig).toMatchObject({
      previousSubscription: { providerConfig: { webhookSecret: OLD_SECRET } },
    })

    await deploy(NEW_SECRET)
    const kept = await liveWebhook()
    expect(kept.id).toBe(replacement.id)
    expect(kept.providerConfig).toMatchObject({ webhookSecret: NEW_SECRET })
    expect(kept.providerConfig).not.toHaveProperty('previousSubscription')
  })

  it('is told apart from an older entry that cleanup still needs', async () => {
    const { deploy, liveWebhook } = await createDeployment()
    await deploy(NEW_SECRET)
    const { id, providerConfig } = await liveWebhook()
    const previousSubscription = { provider: 'gitlab', providerConfig: { externalId: 'older' } }
    await db
      .update(webhook)
      .set({ providerConfig: { ...toRecord(providerConfig), previousSubscription } })
      .where(eq(webhook.id, id))

    await deploy(NEW_SECRET)
    expect((await liveWebhook()).providerConfig).toMatchObject({ previousSubscription })
  })

  it('is not in what the webhook API returns', async () => {
    const { workflowId, deploy, liveWebhook } = await createDeployment()
    await deploy(OLD_SECRET)
    await deploy(NEW_SECRET)
    const live = await liveWebhook()
    expect(JSON.stringify(live.providerConfig)).toContain(OLD_SECRET)

    authMockFns.mockGetSession.mockResolvedValue({
      user: { id: owner },
      session: { id: 'session-1' },
    })
    const url = 'https://test.sim.ai/api/webhooks'
    const context = createRouteContext({ id: live.id })
    const responses = [
      await listWebhooks(new NextRequest(url), createRouteContext({})),
      await listWebhooks(
        new NextRequest(`${url}?workflowId=${workflowId}&blockId=trigger`),
        createRouteContext({})
      ),
      await getWebhook(new NextRequest(`${url}/${live.id}`), context),
      await patchWebhook(
        new NextRequest(`${url}/${live.id}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ isActive: true }),
        }),
        context
      ),
    ]
    for (const response of responses) {
      expect(response.status).toBe(200)
      const text = await response.text()
      expect(text).not.toContain('subscriptionScope')
      expect(text).toContain(live.id)
      expect(text).not.toContain(OLD_SECRET)
    }
  })

  it('stops working when the trigger is removed', async () => {
    const { deploy, deliver } = await createDeployment()
    await deploy(OLD_SECRET)
    await deploy(NEW_SECRET)
    await deploy(null)
    expect(await deliver(OLD_SECRET, 'a')).toBe(404)
  })

  it.each([
    ['replaces the registration', THIRD_SECRET],
    ['keeps the registration', NEW_SECRET],
  ])(
    'stops working on undeploy, also after a deploy that %s before cleanup ran',
    async (_label, secret) => {
      const { deploy, undeploy, deliver } = await createDeployment()
      await deploy(OLD_SECRET)
      await deploy(NEW_SECRET)
      await undeploy()
      expect(await deliver(OLD_SECRET, 'a')).toBe(404)

      await deploy(secret)
      expect(await deliver(OLD_SECRET, 'a')).toBe(401)
      if (secret !== NEW_SECRET) expect(await deliver(NEW_SECRET, 'a')).toBe(401)
      expect(await deliver(secret, 'a')).toBe(200)
    }
  )
})
