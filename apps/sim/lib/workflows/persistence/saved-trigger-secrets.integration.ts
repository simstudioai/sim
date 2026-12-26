/**
 * Workflow reads against real PostgreSQL where the stored blocks still hold what the editor used to
 * copy into them from a trigger's live webhook: no read returns the copied secrets, while typed
 * secrets (including those an older draft saved only in `triggerConfig`), other settings and the
 * config the next deploy builds stay as they were.
 */
import { db } from '@sim/db'
import {
  permissions,
  user,
  workflow,
  workflowBlocks,
  workflowDeploymentVersion,
  workflowExecutionLogs,
  workflowExecutionSnapshots,
  workspace,
} from '@sim/db/schema'
import { openSealedJsonValue } from '@sim/db/sealed-json'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import {
  createSessionPrincipal,
  createWorkspaceApiKeyPrincipal,
} from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { loadWorkflowFromNormalizedTablesRaw } from '@sim/workflow-persistence/load'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readExecutionSnapshotUseCase } from '@/lib/logs/application/read-execution-snapshot'
import { resolveWebhookConfigForBlock } from '@/lib/webhooks/deploy'
import { projectDesiredWebhookProviderConfig } from '@/lib/webhooks/provider-subscriptions'
import { exportWorkflow } from '@/lib/workflows/application/import-export'
import { readWorkflowDefinition } from '@/lib/workflows/application/read-workflow-definition'
import {
  readWorkflowGraph,
  readWorkflowOutline,
} from '@/lib/workflows/application/read-workflow-graph'
import { readWorkflowVersion } from '@/lib/workflows/application/read-workflow-version'
import { checkNeedsRedeployment } from '@/lib/workflows/deployment-status'
import { duplicateWorkflow } from '@/lib/workflows/persistence/duplicate'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'
import { useSubBlockStore } from '@/stores/workflows/subblock/store'
import type { BlockState } from '@/stores/workflows/workflow/types'

const ownerId = generateId()
const viewerId = generateId()
const workspaceId = generateId()
const workflowId = generateId()
const executionId = generateId()
const viewer = createSessionPrincipal({ userId: viewerId, sessionId: generateId() })
const apiKey = createWorkspaceApiKeyPrincipal({ workspaceId, keyId: generateId() })

const ISSUED = 'signing-secret-the-provider-issued'
const TYPED = {
  apiToken: 'typed-api-token',
  signingSecret: 'typed-signing-secret',
  leftover: 'typed-before-switching-to-automatic',
  token: 'typed-bearer-token',
  slackSigningSecret: 'typed-slack-signing-secret',
  slackBotToken: 'typed-slack-bot-token',
  githubSecret: 'typed-github-secret',
  teamsSecret: 'typed-teams-secret',
  mailPassword: 'typed-mail-password',
}

/** A block as the database holds it, whose field values are wider than the editor's types. */
interface StoredBlock extends Omit<BlockState, 'subBlocks'> {
  subBlocks: Record<string, { id: string; type: string; value: unknown }>
}

function triggerBlock(
  type: string,
  fields: Record<string, unknown>,
  triggerConfig?: Record<string, unknown>
): StoredBlock {
  const id = generateId()
  const values = { ...fields, ...(triggerConfig && { triggerConfig }) }
  return {
    id,
    type,
    name: `${type} ${id}`,
    position: { x: 0, y: 0 },
    enabled: true,
    horizontalHandles: true,
    triggerMode: true,
    outputs: {},
    subBlocks: Object.fromEntries(
      Object.entries(values).map(([key, value]) => [key, { id: key, type: 'short-input', value }])
    ),
  }
}

const automatic = {
  selectedTriggerId: 'plane_project_created',
  autoRegister: true,
  triggerApiKey: TYPED.apiToken,
  triggerWorkspaceSlug: 'acme',
}
const automaticCopy = {
  autoRegister: true,
  triggerApiKey: TYPED.apiToken,
  triggerWorkspaceSlug: 'acme',
  subscriptionActivationPending: false,
  webhookSecret: ISSUED,
}
const automaticCopyKept = {
  autoRegister: true,
  triggerWorkspaceSlug: 'acme',
  subscriptionActivationPending: false,
}

const stored = {
  /** The provider issued the signing secret, and the editor filled the blank field with it. */
  issued: triggerBlock('plane', { ...automatic, webhookSecret: ISSUED }, automaticCopy),
  /** The same copy, saved while the field was still blank. */
  blank: triggerBlock('plane', { ...automatic, webhookSecret: null }, automaticCopy),
  /** A secret typed for manual setup stays in its field after a switch to automatic setup. */
  leftover: triggerBlock('plane', { ...automatic, webhookSecret: TYPED.leftover }, automaticCopy),
  /** Manual setup: the copy repeats the typed secret. */
  manual: triggerBlock(
    'plane',
    {
      selectedTriggerId: 'plane_project_created',
      autoRegister: false,
      webhookSecret: TYPED.signingSecret,
    },
    { autoRegister: false, webhookSecret: TYPED.signingSecret }
  ),
  /** The IP allowlist has no field: the copy is the only place it is saved. */
  generic: triggerBlock(
    'generic_webhook',
    { requireAuth: true, token: TYPED.token },
    { requireAuth: true, token: TYPED.token, allowedIps: ['203.0.113.7'] }
  ),
  /** This trigger is issued its secret; the blank field belongs to the block's older triggers. */
  undeclared: triggerBlock(
    'linear_v2',
    {
      selectedTriggerId: 'linear_issue_created_v2',
      apiKey: '{{LINEAR_API_KEY}}',
      webhookSecret: null,
    },
    {
      apiKey: '{{LINEAR_API_KEY}}',
      webhookSecret: ISSUED,
      setupScript: `const secret = '${ISSUED}'`,
      previousSubscription: { providerConfig: { webhookSecret: ISSUED } },
    }
  ),
  /** The same copy after a switch to a trigger that takes a typed secret. */
  switched: triggerBlock(
    'linear_v2',
    { selectedTriggerId: 'linear_issue_created', webhookSecret: null },
    { apiKey: '{{LINEAR_API_KEY}}', webhookSecret: ISSUED }
  ),
}
/** Older drafts, saved when `triggerConfig` was the only place a trigger's settings were kept. */
const older = {
  unrecorded: triggerBlock(
    'slack',
    { signingSecret: null, botToken: '' },
    { signingSecret: TYPED.slackSigningSecret, botToken: TYPED.slackBotToken }
  ),
  recorded: triggerBlock(
    'github',
    { selectedTriggerId: null, triggerId: 'github_webhook' },
    { triggerId: 'github_webhook', webhookSecret: TYPED.githubSecret }
  ),
  /** Saved before the block had a field to pick its trigger. */
  beforePicker: triggerBlock('microsoft_teams', {}, { hmacSecret: TYPED.teamsSecret }),
  /** The block and its only trigger have different names. */
  poller: triggerBlock('imap', { password: null }, { password: TYPED.mailPassword }),
}
/** No trigger was picked, so nothing says who supplied the secret. */
const unpicked = triggerBlock('attio', { selectedTriggerId: null }, { webhookSecret: ISSUED })
/** Nothing records the trigger, and no single trigger takes both of these secrets. */
const mixed = triggerBlock('vercel', {}, { apiKey: TYPED.apiToken, webhookSecret: ISSUED })
const storedBlocks = [...Object.values(stored), ...Object.values(older), unpicked, mixed]
const graph = (blocks: StoredBlock[]) => ({
  blocks: Object.fromEntries(blocks.map((block) => [block.id, block])),
  edges: [],
  loops: {},
  parallels: {},
})

/** `block` with the given field values. */
function withFields(block: StoredBlock, values: Record<string, unknown>): StoredBlock {
  const fields = Object.entries(values).map(([id, value]) => [
    id,
    { id, type: 'short-input', value },
  ])
  return { ...block, subBlocks: { ...block.subBlocks, ...Object.fromEntries(fields) } }
}

function blockRow(block: StoredBlock, ownerWorkflowId: string) {
  return {
    id: block.id,
    workflowId: ownerWorkflowId,
    type: block.type,
    name: block.name,
    positionX: '0',
    positionY: '0',
    triggerMode: true,
    subBlocks: block.subBlocks,
  }
}

async function insertWorkflow(id: string, blocks: StoredBlock[], deployed: StoredBlock[]) {
  const now = new Date()
  await db.insert(workflow).values({
    id,
    userId: ownerId,
    workspaceId,
    name: id,
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
    isDeployed: true,
  })
  await db.insert(workflowBlocks).values(blocks.map((block) => blockRow(block, id)))
  await db.insert(workflowDeploymentVersion).values({
    id: generateId(),
    workflowId: id,
    version: 1,
    isActive: true,
    state: { ...graph(deployed), variables: {} },
  })
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    [ownerId, viewerId].map((id) => ({
      id,
      name: 'Saved trigger secrets',
      email: `${id}@saved-trigger-secrets.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Saved trigger secrets',
    ownerId,
    billedAccountUserId: ownerId,
  })
  await db.insert(permissions).values(
    [
      { userId: ownerId, permissionType: 'admin' as const },
      { userId: viewerId, permissionType: 'read' as const },
    ].map((grant) => ({
      id: generateId(),
      entityType: 'workspace',
      entityId: workspaceId,
      ...grant,
    }))
  )
  await insertWorkflow(workflowId, storedBlocks, storedBlocks)
  const snapshotId = generateId()
  await db.insert(workflowExecutionSnapshots).values({
    id: snapshotId,
    workflowId,
    stateHash: snapshotId,
    stateData: graph(storedBlocks),
  })
  await db.insert(workflowExecutionLogs).values({
    id: generateId(),
    workflowId,
    workspaceId,
    executionId,
    stateSnapshotId: snapshotId,
    level: 'info',
    trigger: 'webhook',
    startedAt: now,
    executionData: {},
  })
})

afterAll(async () => {
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(sql`${user.id} IN (${ownerId}, ${viewerId})`)
  await db.$client.end()
})

type Blocks = Record<string, { subBlocks: Record<string, { value?: unknown }> }>

/** Reads that return a block's typed fields as they are, to anyone who can open the workflow. */
const FULL_READS: Record<string, () => Promise<unknown>> = {
  'the draft graph': async () =>
    (await readWorkflowGraph.execute({ principal: viewer, input: { workflowId } })).blocks,
  'the workflow the editor opens': async () =>
    (
      await readWorkflowDefinition.execute({
        principal: viewer,
        input: { workflowId, state: 'draft' },
      })
    ).state?.blocks,
  'the deployed workflow': async () =>
    (
      await readWorkflowDefinition.execute({
        principal: viewer,
        input: { workflowId, state: 'deployed' },
      })
    ).state?.blocks,
  'a deployment version': async () =>
    (
      await readWorkflowVersion.execute({
        principal: viewer,
        input: { workflowId, version: 1, includeCredentialValues: true },
      })
    ).version.state.blocks,
  "a run's snapshot": async () =>
    (
      (await readExecutionSnapshotUseCase.execute({ principal: viewer, input: { executionId } }))
        .workflowState as { blocks: unknown }
    ).blocks,
  'the graph a realtime join sends': async () =>
    (await loadWorkflowFromNormalizedTablesRaw(workflowId))?.blocks,
}

/** Reads that also withhold or omit typed secrets. */
const SANITIZED_READS: Record<string, () => Promise<unknown>> = {
  'an export': () => exportWorkflow.execute({ principal: viewer, input: { workflowId } }),
  'a deployment version over the API': () =>
    readWorkflowVersion.execute({ principal: apiKey, input: { workflowId, version: 1 } }),
}

describe('reading a workflow whose blocks hold copied trigger secrets', () => {
  it('starts from stored copies', async () => {
    const [{ copies }] = await db
      .select({
        copies: sql<number>`count(*) FILTER (WHERE jsonb_exists(${workflowBlocks.subBlocks} -> 'triggerConfig' -> 'value', 'webhookSecret'))::int`,
      })
      .from(workflowBlocks)
      .where(eq(workflowBlocks.workflowId, workflowId))
    expect(copies).toBe(9)
  })

  it.each(Object.keys(FULL_READS))(
    'leaves the copies out of %s and keeps what a person set',
    async (name) => {
      const blocks = (await FULL_READS[name]()) as Blocks
      expect(JSON.stringify(blocks)).not.toContain(ISSUED)

      const fieldsOf = (block: StoredBlock) => blocks[block.id].subBlocks
      expect(fieldsOf(stored.issued).triggerConfig.value).toEqual(automaticCopyKept)
      expect(fieldsOf(stored.issued).triggerApiKey.value).toBe(TYPED.apiToken)
      expect(fieldsOf(stored.leftover).webhookSecret.value).toBe(TYPED.leftover)
      expect(fieldsOf(stored.manual).triggerConfig.value).toEqual({ autoRegister: false })
      expect(fieldsOf(stored.manual).webhookSecret.value).toBe(TYPED.signingSecret)
      expect(fieldsOf(stored.generic).triggerConfig.value).toEqual({
        requireAuth: true,
        allowedIps: ['203.0.113.7'],
      })
      expect(fieldsOf(stored.generic).token.value).toBe(TYPED.token)
      expect(fieldsOf(stored.blank).triggerConfig.value).toEqual(automaticCopyKept)
      const reference = { apiKey: '{{LINEAR_API_KEY}}' }
      expect(fieldsOf(stored.undeclared).triggerConfig.value).toEqual(reference)
      expect(fieldsOf(stored.switched).triggerConfig.value).toEqual(reference)
      for (const block of Object.values(older)) {
        expect(fieldsOf(block).triggerConfig.value).toEqual(block.subBlocks.triggerConfig.value)
      }
    }
  )

  it.each(Object.keys(SANITIZED_READS))('returns no trigger secret in %s', async (name) => {
    const text = JSON.stringify(await SANITIZED_READS[name]())
    expect(text).toContain('203.0.113.7')
    for (const secret of [ISSUED, ...Object.values(TYPED)]) expect(text).not.toContain(secret)
  })

  it("leaves the copies out of the Assistant's view", async () => {
    const outline = await readWorkflowOutline.execute({ principal: viewer, input: { workflowId } })
    expect(JSON.stringify(outline)).not.toContain(ISSUED)
  })

  it('duplicates the typed secrets without the issued one', async () => {
    const copy = await duplicateWorkflow({
      sourceWorkflowId: workflowId,
      userId: ownerId,
      name: 'Copy',
      workspaceId,
    })
    const blocks = (await loadWorkflowFromNormalizedTablesRaw(copy.id))?.blocks ?? {}
    const secrets = Object.values(blocks)
      .filter((block) => block.type === 'plane')
      .map((block) => block.subBlocks.webhookSecret.value)
    expect(new Set(secrets)).toEqual(new Set([null, TYPED.leftover, TYPED.signingSecret]))
  })
})

describe('opening an older draft that saved its secrets only in triggerConfig', () => {
  it('fills the blank fields the editor shows', async () => {
    const blocks = (await loadWorkflowFromNormalizedTablesRaw(workflowId))?.blocks ?? {}
    useWorkflowRegistry.setState({ activeWorkflowId: workflowId })
    useSubBlockStore.getState().initializeFromWorkflow(workflowId, blocks)
    const shown = useSubBlockStore.getState().workflowValues[workflowId]
    expect(shown[older.unrecorded.id]).toMatchObject({
      signingSecret: TYPED.slackSigningSecret,
      botToken: TYPED.slackBotToken,
    })
  })

  it('asks for no update once the fields are filled in', async () => {
    const id = generateId()
    const live = { ...older.unrecorded, id: generateId() }
    const draft = withFields(live, {
      signingSecret: TYPED.slackSigningSecret,
      botToken: TYPED.slackBotToken,
    })
    await insertWorkflow(id, [draft], [live])
    expect(await checkNeedsRedeployment(id)).toBe(false)
  })
})

describe('redeploying a workflow whose blocks hold copied trigger secrets', () => {
  it.each(Object.keys(stored) as (keyof typeof stored)[])(
    'registers the %s trigger with the same config as before',
    async (name) => {
      const desired = async (block: BlockState) => {
        const resolved = await resolveWebhookConfigForBlock({
          block,
          blocks: { [block.id]: block },
          workflow: { id: workflowId, workspaceId },
          userId: ownerId,
          requestId: generateId(),
        })
        if (!resolved?.success) throw new Error(`Not deployable: ${JSON.stringify(resolved)}`)
        const { provider, providerConfig } = resolved.config
        return projectDesiredWebhookProviderConfig(provider, providerConfig)
      }
      const loaded = await loadWorkflowFromNormalizedTablesRaw(workflowId)
      const block = loaded?.blocks[stored[name].id] as BlockState
      const [{ subBlocks }] = await db
        .select({
          subBlocks: sql`${workflowBlocks.subBlocks}`.mapWith(
            openSealedJsonValue<BlockState['subBlocks']>
          ),
        })
        .from(workflowBlocks)
        .where(eq(workflowBlocks.id, block.id))
      expect(await desired(block)).toEqual(await desired({ ...block, subBlocks }))
    }
  )

  it.each([
    { deployed: 'before the copies were made', withCopies: false },
    { deployed: 'with the copies', withCopies: true },
  ])('asks for no update when the live version was saved $deployed', async ({ withCopies }) => {
    const id = generateId()
    const { issued } = stored
    const draft = { ...issued, id: generateId() }
    const { triggerConfig: _copy, webhookSecret, ...typedFields } = draft.subBlocks
    const uncopied = {
      ...draft,
      subBlocks: { ...typedFields, webhookSecret: { ...webhookSecret, value: null } },
    }
    await insertWorkflow(id, [draft], [withCopies ? draft : uncopied])
    expect(await checkNeedsRedeployment(id)).toBe(false)
  })

  it.each([
    {
      change: 'only the copy, which a later registration replaced',
      draft: { triggerConfig: { ...automaticCopy, webhookSecret: 'issued-later' } },
      needsUpdate: false,
    },
    { change: 'automatic registration', draft: { autoRegister: false }, needsUpdate: true },
  ])('answers $needsUpdate when the draft changed $change', async ({ draft, needsUpdate }) => {
    const id = generateId()
    const live = { ...stored.issued, id: generateId() }
    await insertWorkflow(id, [withFields(live, draft)], [live])
    expect(await checkNeedsRedeployment(id)).toBe(needsUpdate)
  })

  it('asks for an update when a typed secret changed', async () => {
    const id = generateId()
    const live = { ...stored.manual, id: generateId() }
    await insertWorkflow(id, [withFields(live, { webhookSecret: 'typed-later' })], [live])
    expect(await checkNeedsRedeployment(id)).toBe(true)
  })
})
