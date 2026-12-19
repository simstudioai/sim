import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { db } from '@sim/db'
import { webhook, workflow, workflowDeploymentVersion } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import {
  assertWorkflowMutable,
  authorizeWorkflowByWorkspacePermission,
  WorkflowLockedError,
} from '@sim/platform-authz/workflow'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId, generateShortId } from '@sim/utils/id'
import { omit, toRecord } from '@sim/utils/object'
import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm'
import { type NextRequest, NextResponse } from 'next/server'
import { listWebhooksContract, upsertWebhookContract } from '@/lib/api/contracts/webhooks'
import { parseRequest } from '@/lib/api/server'
import { unavailableFailureResponse } from '@/lib/api/server/orchestration-response'
import { getSession } from '@/lib/auth'
import { authorizeCredentialUseForAuth } from '@/lib/auth/credential-access'
import { AuthType } from '@/lib/auth/hybrid'
import { PlatformEvents } from '@/lib/core/telemetry'
import { generateRequestId } from '@/lib/core/utils/request'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import {
  capabilityRefusal,
  isWorkspaceCapabilityWithheld,
} from '@/lib/permission-groups/capability-assertions'
import { captureServerEvent } from '@/lib/posthog/server'
import { resolveEnvVarsInObject } from '@/lib/webhooks/env-resolver'
import {
  activateExternalWebhookSubscription,
  cleanupExternalWebhook,
  createExternalWebhookSubscription,
  shouldRecreateExternalWebhookSubscription,
} from '@/lib/webhooks/provider-subscriptions'
import { getProviderHandler } from '@/lib/webhooks/providers'
import { WebhookDeploymentConfigurationError } from '@/lib/webhooks/providers/errors'
import { readSubscriptionActivationFailure } from '@/lib/webhooks/subscription-activation'
import { mergeNonUserFields } from '@/lib/webhooks/utils'
import { findConflictingWebhookPathOwner } from '@/lib/webhooks/utils.server'
import { accessibleWorkspaceIdsQuery } from '@/lib/workspaces/utils'

const logger = createLogger('WebhooksAPI')

export const dynamic = 'force-dynamic'

async function revertSavedWebhook(
  savedWebhook: any,
  existingWebhook: any,
  requestId: string
): Promise<void> {
  if (existingWebhook) {
    await db
      .update(webhook)
      .set({
        workflowId: existingWebhook.workflowId,
        deploymentVersionId: existingWebhook.deploymentVersionId,
        blockId: existingWebhook.blockId,
        path: existingWebhook.path,
        provider: existingWebhook.provider,
        providerConfig: existingWebhook.providerConfig,
        isActive: existingWebhook.isActive,
        archivedAt: existingWebhook.archivedAt,
        updatedAt: existingWebhook.updatedAt,
      })
      .where(eq(webhook.id, savedWebhook.id))
    logger.info('Restored previous webhook configuration after failed re-save', {
      requestId,
      webhookId: savedWebhook.id,
    })
    return
  }

  await db.delete(webhook).where(eq(webhook.id, savedWebhook.id))
}

// Get all webhooks for the current user
export const GET = withRouteHandler(async (request: NextRequest) => {
  try {
    const session = await getSession()
    if (!session?.user?.id) {
      logger.warn('Unauthorized webhooks access attempt')
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const parsed = await parseRequest(listWebhooksContract, request, {})
    if (!parsed.success) return parsed.response
    const { workflowId, blockId } = parsed.data.query

    if (workflowId && blockId) {
      // Collaborative-aware path: allow collaborators with read access to view webhooks
      // Fetch workflow to verify access
      const wf = await db
        .select({ id: workflow.id, userId: workflow.userId, workspaceId: workflow.workspaceId })
        .from(workflow)
        .where(eq(workflow.id, workflowId))
        .limit(1)

      if (!wf.length) {
        logger.warn(`Workflow not found: ${workflowId}`)
        return NextResponse.json({ error: 'Workflow not found' }, { status: 404 })
      }

      const wfRecord = wf[0]
      const authorization = await authorizeWorkflowByWorkspacePermission({
        workflowId: wfRecord.id,
        userId: session.user.id,
        action: 'read',
      })
      const canRead = authorization.allowed

      if (!canRead) {
        logger.warn(
          `User ${session.user.id} denied permission to read webhooks for workflow ${workflowId}`
        )
        return NextResponse.json({ webhooks: [] }, { status: 200 })
      }

      const webhooks = await db
        .select({
          webhook: webhook,
          workflow: {
            id: workflow.id,
            name: workflow.name,
          },
        })
        .from(webhook)
        .innerJoin(workflow, eq(webhook.workflowId, workflow.id))
        .leftJoin(
          workflowDeploymentVersion,
          and(
            eq(workflowDeploymentVersion.workflowId, workflow.id),
            eq(workflowDeploymentVersion.isActive, true)
          )
        )
        .where(
          and(
            eq(webhook.workflowId, workflowId),
            eq(webhook.blockId, blockId),
            isNull(webhook.archivedAt),
            or(
              eq(webhook.deploymentVersionId, workflowDeploymentVersion.id),
              and(isNull(workflowDeploymentVersion.id), isNull(webhook.deploymentVersionId))
            )
          )
        )
        .orderBy(desc(webhook.updatedAt))

      logger.info(
        `Retrieved ${webhooks.length} webhooks for workflow ${workflowId} block ${blockId}`
      )
      const now = new Date()
      return NextResponse.json(
        {
          webhooks: webhooks.map((item) => ({
            ...item,
            webhook: {
              ...item.webhook,
              subscriptionActivationFailure: readSubscriptionActivationFailure(item.webhook, now),
            },
          })),
        },
        { status: 200 }
      )
    }

    if (workflowId && !blockId) {
      // For now, allow the call but return empty results to avoid breaking the UI
      return NextResponse.json({ webhooks: [] }, { status: 200 })
    }

    const webhooks = await db
      .select({
        webhook: webhook,
        workflow: {
          id: workflow.id,
          name: workflow.name,
        },
      })
      .from(webhook)
      .innerJoin(workflow, eq(webhook.workflowId, workflow.id))
      .where(
        and(
          inArray(workflow.workspaceId, accessibleWorkspaceIdsQuery(session.user.id, 'all')),
          isNull(webhook.archivedAt)
        )
      )

    logger.info(`Retrieved ${webhooks.length} workspace-accessible webhooks`)
    return NextResponse.json({ webhooks }, { status: 200 })
  } catch (error) {
    logger.error('Error fetching webhooks', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
})

// Create or Update a webhook
export const POST = withRouteHandler(async (request: NextRequest) => {
  const requestId = generateRequestId()
  const session = await getSession()
  const userId = session?.user?.id

  if (!userId) {
    logger.warn('Unauthorized webhook creation attempt')
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const parsed = await parseRequest(upsertWebhookContract, request, {})
    if (!parsed.success) return parsed.response

    const body = parsed.data.body
    const { workflowId, path, providerConfig, blockId } = body
    const provider = body.provider || ''

    // Validate input
    if (!workflowId) {
      logger.warn('Missing required fields for webhook creation', {
        hasWorkflowId: !!workflowId,
        hasPath: !!path,
      })
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
    }

    // Determine final path with special handling for credential-based providers
    // to avoid generating a new path on every save.
    let finalPath = path
    const credentialBasedProviders = ['gmail', 'outlook']
    const isCredentialBased = credentialBasedProviders.includes(provider)
    // Treat Microsoft Teams chat subscription as credential-based for path generation purposes
    const isMicrosoftTeamsChatSubscription =
      provider === 'microsoft-teams' &&
      typeof providerConfig === 'object' &&
      providerConfig?.triggerId === 'microsoftteams_chat_subscription'

    // If path is missing
    if (!finalPath || finalPath.trim() === '') {
      if (isCredentialBased || isMicrosoftTeamsChatSubscription) {
        // Try to reuse existing path for this workflow+block if one exists
        if (blockId) {
          const existingForBlock = await db
            .select({ id: webhook.id, path: webhook.path })
            .from(webhook)
            .leftJoin(
              workflowDeploymentVersion,
              and(
                eq(workflowDeploymentVersion.workflowId, workflowId),
                eq(workflowDeploymentVersion.isActive, true)
              )
            )
            .where(
              and(
                eq(webhook.workflowId, workflowId),
                eq(webhook.blockId, blockId),
                isNull(webhook.archivedAt),
                or(
                  eq(webhook.deploymentVersionId, workflowDeploymentVersion.id),
                  and(isNull(workflowDeploymentVersion.id), isNull(webhook.deploymentVersionId))
                )
              )
            )
            .limit(1)

          if (existingForBlock.length > 0) {
            finalPath = existingForBlock[0].path ?? ''
            logger.info(`Reusing existing generated path for ${provider} trigger`)
          }
        }

        // If still no path, generate a new dummy path (first-time save)
        if (!finalPath || finalPath.trim() === '') {
          finalPath = `${provider}-${generateId()}`
          logger.info(`Generated webhook path for ${provider} trigger`)
        }
      } else {
        logger.warn('Missing path for webhook creation', {
          hasWorkflowId: !!workflowId,
          hasPath: !!path,
        })
        return NextResponse.json({ error: 'Missing required path' }, { status: 400 })
      }
    }

    // Check if the workflow exists and user has permission to modify it
    const workflowData = await db
      .select({
        id: workflow.id,
        userId: workflow.userId,
        workspaceId: workflow.workspaceId,
        deploymentVersionId: workflowDeploymentVersion.id,
      })
      .from(workflow)
      .leftJoin(
        workflowDeploymentVersion,
        and(
          eq(workflowDeploymentVersion.workflowId, workflow.id),
          eq(workflowDeploymentVersion.isActive, true)
        )
      )
      .where(eq(workflow.id, workflowId))
      .limit(1)

    if (workflowData.length === 0) {
      logger.warn(`Workflow not found: ${workflowId}`)
      return NextResponse.json({ error: 'Workflow not found' }, { status: 404 })
    }

    const workflowRecord = workflowData[0]

    const authorization = await authorizeWorkflowByWorkspacePermission({
      workflowId,
      userId,
      action: 'write',
    })
    const canModify = authorization.allowed

    if (!canModify) {
      logger.warn(`User ${userId} denied permission to modify webhook for workflow ${workflowId}`)
      return NextResponse.json({ error: 'Access denied' }, { status: 403 })
    }
    await assertWorkflowMutable(workflowId)

    // Determine existing webhook to update (prefer by workflow+block for credential-based providers)
    let targetWebhookId: string | null = null
    if (isCredentialBased && blockId) {
      const existingForBlock = await db
        .select({ id: webhook.id })
        .from(webhook)
        .leftJoin(
          workflowDeploymentVersion,
          and(
            eq(workflowDeploymentVersion.workflowId, workflowId),
            eq(workflowDeploymentVersion.isActive, true)
          )
        )
        .where(
          and(
            eq(webhook.workflowId, workflowId),
            eq(webhook.blockId, blockId),
            isNull(webhook.archivedAt),
            or(
              eq(webhook.deploymentVersionId, workflowDeploymentVersion.id),
              and(isNull(workflowDeploymentVersion.id), isNull(webhook.deploymentVersionId))
            )
          )
        )
        .limit(1)
      if (existingForBlock.length > 0) {
        targetWebhookId = existingForBlock[0].id
      }
    }
    if (!targetWebhookId) {
      const conflictingOwner = await findConflictingWebhookPathOwner({
        path: finalPath,
        workflowId,
      })
      if (conflictingOwner) {
        logger.warn('Webhook path conflict', { workflowId, conflictingOwner })
        return NextResponse.json(
          { error: 'Webhook path already exists.', code: 'PATH_EXISTS' },
          { status: 409 }
        )
      }

      const imapDeploymentCondition =
        provider === 'imap'
          ? workflowRecord.deploymentVersionId
            ? eq(webhook.deploymentVersionId, workflowRecord.deploymentVersionId)
            : isNull(webhook.deploymentVersionId)
          : undefined
      const ownExisting = await db
        .select({ id: webhook.id })
        .from(webhook)
        .where(
          and(
            eq(webhook.path, finalPath),
            eq(webhook.workflowId, workflowId),
            isNull(webhook.archivedAt),
            imapDeploymentCondition
          )
        )
        .limit(1)
      if (ownExisting.length > 0) {
        targetWebhookId = ownExisting[0].id
      }
    }

    let savedWebhook: any = null
    let existingWebhook: any = null
    /**
     * `userId` is server-owned: the polling token resolver falls back to that
     * user's own OAuth account when no credential is set. It is neither accepted
     * from the client nor carried forward from a stored row; Gmail and Outlook
     * polling setup derive it again from the credential after the save.
     */
    const originalProviderConfig: Record<string, unknown> = omit(providerConfig || {}, [
      'userId',
      'previousSubscription',
      'subscriptionActivationPending',
      'subscriptionActivationFailure',
    ])
    let resolvedProviderConfig = await resolveEnvVarsInObject(
      originalProviderConfig,
      userId,
      workflowRecord.workspaceId || undefined
    )

    let externalSubscriptionCreated = false
    const createTempWebhookData = (providerConfigOverride = resolvedProviderConfig) => ({
      id: targetWebhookId || generateShortId(),
      path: finalPath,
      provider,
      providerConfig: providerConfigOverride,
    })

    const userProvided = originalProviderConfig
    const configToSave: Record<string, unknown> = { ...userProvided }

    if (targetWebhookId) {
      const existingRows = await db
        .select()
        .from(webhook)
        .where(eq(webhook.id, targetWebhookId))
        .limit(1)
      existingWebhook = existingRows[0] || null
    }

    /**
     * permission-group-enforced: triggers.webhook — a raw upsert handler with no
     * application operation to declare the capability on, so it is asserted
     * here.
     *
     * Creation and reactivation, because both end with a workflow newly
     * reachable from an inbound webhook: this upsert always writes
     * `isActive: true`, so re-saving a dormant webhook turns it back on exactly
     * as `PATCH /api/webhooks/[id]` would, and that route already gates the same
     * transition.
     *
     * Re-saving an already-active webhook is not gated. It changes the config of
     * an endpoint that is already reachable and adds no exposure, and refusing
     * it would strand a member unable to repair a live integration — the same
     * reason inbound delivery is never gated. Inbound delivery runs with no
     * session to resolve a group against, and refusing there would break live
     * integrations at the provider rather than in Sim. Removing existing
     * exposure stays a deliberate act of deleting or deactivating the webhook.
     */
    if (!existingWebhook || existingWebhook.isActive === false) {
      const withheld = workflowRecord.workspaceId
        ? await isWorkspaceCapabilityWithheld(
            userId,
            workflowRecord.workspaceId,
            'triggers.webhook'
          )
        : false
      if (withheld) {
        logger.warn(
          `Webhook ${existingWebhook ? 'reactivation' : 'creation'} blocked by permission group`,
          {
            userId,
            workflowId,
          }
        )
        return NextResponse.json({ error: capabilityRefusal('triggers.webhook') }, { status: 403 })
      }
    }

    const shouldRecreateSubscription =
      existingWebhook &&
      shouldRecreateExternalWebhookSubscription({
        previousProvider: existingWebhook.provider as string,
        nextProvider: provider,
        previousConfig: toRecord(existingWebhook.providerConfig),
        nextConfig: resolvedProviderConfig,
      })

    /**
     * Subscription handlers, pollers, and subscription cleanup look `credentialId`
     * up by id alone and mint tokens as its owner, so every credential this save
     * acts with must be usable by the actor in the workflow's workspace before
     * anything is subscribed, cleaned up, or saved: the requested one, and the
     * stored one when it is merged back (the request omits `credentialId`) or
     * cleans up the previous subscription (recreation).
     */
    const usesStoredCredential =
      existingWebhook && (shouldRecreateSubscription || !('credentialId' in originalProviderConfig))
    const credentialIds = [
      originalProviderConfig.credentialId,
      usesStoredCredential ? existingWebhook.providerConfig?.credentialId : undefined,
      existingWebhook
        ? toRecord(toRecord(existingWebhook.providerConfig?.previousSubscription).providerConfig)
            .credentialId
        : undefined,
    ].filter((id) => id != null && id !== '')

    /** The row stores the unresolved text, so only a literal credential id can be authorized. */
    if (
      resolvedProviderConfig.credentialId !== originalProviderConfig.credentialId ||
      !credentialIds.every((id): id is string => typeof id === 'string')
    ) {
      return NextResponse.json(
        { error: 'providerConfig.credentialId must be a literal credential id' },
        { status: 400 }
      )
    }

    for (const credentialId of new Set(credentialIds)) {
      const credentialAccess = await authorizeCredentialUseForAuth(
        { success: true, userId, authType: AuthType.SESSION },
        { credentialId, workflowId }
      )
      if (!credentialAccess.ok) {
        logger.warn('Webhook credential reference denied', {
          userId,
          workflowId,
          credentialId,
          reason: credentialAccess.error,
        })
        return NextResponse.json({ error: credentialAccess.error }, { status: 403 })
      }
    }

    if (existingWebhook && shouldRecreateSubscription) {
      const pendingPrevious = toRecord(existingWebhook.providerConfig?.previousSubscription)
      if (typeof pendingPrevious.provider === 'string') {
        if (existingWebhook.providerConfig?.subscriptionActivationPending === true) {
          await activateExternalWebhookSubscription(
            request,
            existingWebhook,
            workflowRecord,
            userId,
            requestId
          )
          existingWebhook.providerConfig.subscriptionActivationPending = false
          await db
            .update(webhook)
            .set({ providerConfig: existingWebhook.providerConfig })
            .where(eq(webhook.id, existingWebhook.id))
        }
        await cleanupExternalWebhook(
          {
            ...existingWebhook,
            provider: pendingPrevious.provider,
            providerConfig: pendingPrevious.providerConfig,
          },
          workflowRecord,
          requestId,
          { throwOnError: true }
        )
        const currentConfig = omit(toRecord(existingWebhook.providerConfig), [
          'previousSubscription',
        ])
        await db
          .update(webhook)
          .set({ providerConfig: currentConfig })
          .where(eq(webhook.id, existingWebhook.id))
        existingWebhook.providerConfig = currentConfig
      }
    }

    const deferPreviousCleanup = Boolean(
      existingWebhook &&
        shouldRecreateSubscription &&
        (getProviderHandler(provider).activateSubscription ||
          getProviderHandler(existingWebhook.provider).activateSubscription)
    )
    if (!existingWebhook || shouldRecreateSubscription) {
      try {
        const result = await createExternalWebhookSubscription(
          request,
          createTempWebhookData(),
          workflowRecord,
          userId,
          requestId
        )
        const updatedConfig = result.updatedProviderConfig as Record<string, unknown>
        mergeNonUserFields(configToSave, updatedConfig, userProvided)
        resolvedProviderConfig = updatedConfig
        externalSubscriptionCreated = result.externalSubscriptionCreated
        if (deferPreviousCleanup && existingWebhook) {
          configToSave.previousSubscription = {
            provider: existingWebhook.provider,
            providerConfig: existingWebhook.providerConfig,
          }
        }
      } catch (err) {
        const unavailable = unavailableFailureResponse(err)
        if (unavailable) {
          logger.warn('External webhook subscription unavailable during an egress outage')
          return unavailable
        }
        const isConfigurationError = err instanceof WebhookDeploymentConfigurationError
        if (isConfigurationError) {
          logger.warn('Rejected webhook trigger configuration', {
            error: err.message,
          })
        } else {
          logger.error('Error creating external webhook subscription', err)
        }
        return NextResponse.json(
          {
            error: 'Failed to create external webhook subscription',
            details: getErrorMessage(err, 'Unknown error'),
          },
          { status: isConfigurationError ? 400 : 500 }
        )
      }
    } else {
      mergeNonUserFields(configToSave, toRecord(existingWebhook.providerConfig), userProvided)
    }
    configToSave.userId = undefined

    try {
      if (targetWebhookId) {
        logger.info('Updating existing webhook', {
          webhookId: targetWebhookId,
          provider,
          hasCredentialId: !!(configToSave as any)?.credentialId,
          credentialId: (configToSave as any)?.credentialId,
        })
        const updatedResult = await db
          .update(webhook)
          .set({
            blockId,
            provider,
            ...(provider === 'imap'
              ? { deploymentVersionId: workflowRecord.deploymentVersionId ?? null }
              : {}),
            providerConfig: configToSave,
            isActive: true,
            updatedAt: new Date(),
          })
          .where(eq(webhook.id, targetWebhookId))
          .returning()
        savedWebhook = updatedResult[0]
        logger.info('Webhook updated successfully', { webhookId: savedWebhook.id })
      } else {
        // Create a new webhook
        const webhookId = generateShortId()
        logger.info(`Creating new webhook with ID: ${webhookId}`)
        const newResult = await db
          .insert(webhook)
          .values({
            id: webhookId,
            workflowId,
            ...(provider === 'imap'
              ? { deploymentVersionId: workflowRecord.deploymentVersionId ?? null }
              : {}),
            blockId,
            path: finalPath,
            provider,
            providerConfig: configToSave,
            isActive: true,
            createdAt: new Date(),
            updatedAt: new Date(),
          })
          .returning()
        savedWebhook = newResult[0]
      }
    } catch (dbError) {
      if (externalSubscriptionCreated) {
        logger.error('DB save failed, cleaning up external subscription', dbError)
        try {
          await cleanupExternalWebhook(
            createTempWebhookData(omit(configToSave, ['previousSubscription'])),
            workflowRecord,
            requestId
          )
        } catch (cleanupError) {
          logger.error(
            'Failed to cleanup external subscription after DB save failure',
            cleanupError
          )
        }
      }
      throw dbError
    }

    if (savedWebhook) {
      if (
        !existingWebhook ||
        shouldRecreateSubscription ||
        configToSave.subscriptionActivationPending === true
      ) {
        await activateExternalWebhookSubscription(
          request,
          savedWebhook,
          workflowRecord,
          userId,
          requestId
        )
        if (configToSave.subscriptionActivationPending === true) {
          configToSave.subscriptionActivationPending = false
          await db
            .update(webhook)
            .set({ providerConfig: configToSave })
            .where(eq(webhook.id, savedWebhook.id))
          savedWebhook.providerConfig = configToSave
        }
      }
      const previousSubscription = toRecord(configToSave.previousSubscription)
      if (typeof previousSubscription.provider === 'string') {
        await cleanupExternalWebhook(
          {
            ...savedWebhook,
            provider: previousSubscription.provider,
            providerConfig: previousSubscription.providerConfig,
          },
          workflowRecord,
          requestId,
          { throwOnError: true }
        )
        configToSave.previousSubscription = undefined
        await db
          .update(webhook)
          .set({ providerConfig: configToSave })
          .where(eq(webhook.id, savedWebhook.id))
        savedWebhook.providerConfig = configToSave
      }
    }

    if (existingWebhook && shouldRecreateSubscription && !deferPreviousCleanup) {
      try {
        await cleanupExternalWebhook(existingWebhook, workflowRecord, requestId)
      } catch (cleanupError) {
        logger.warn(
          `Failed to cleanup previous external webhook subscription ${existingWebhook.id}`,
          cleanupError
        )
      }
    }

    if (savedWebhook) {
      const pollingHandler = getProviderHandler(provider)
      if (pollingHandler.configurePolling) {
        logger.info(`${provider} provider detected. Setting up polling configuration.`)
        try {
          const success = await pollingHandler.configurePolling({
            webhook: savedWebhook,
            requestId,
            userId,
            workspaceId:
              typeof workflowRecord.workspaceId === 'string' ? workflowRecord.workspaceId : null,
            deploymentVersionId: savedWebhook.deploymentVersionId ?? null,
          })

          if (!success) {
            logger.error(`Failed to configure ${provider} polling, rolling back webhook`)
            await revertSavedWebhook(savedWebhook, existingWebhook, requestId)
            return NextResponse.json(
              {
                error: `Failed to configure ${provider} polling`,
                details: 'Please check your account permissions and try again',
              },
              { status: 500 }
            )
          }

          logger.info(`Successfully configured ${provider} polling`)
        } catch (err) {
          logger.error(
            `Error setting up ${provider} webhook configuration, rolling back webhook`,
            err
          )
          await revertSavedWebhook(savedWebhook, existingWebhook, requestId)
          const unavailable = unavailableFailureResponse(err)
          if (unavailable) return unavailable
          return NextResponse.json(
            {
              error: `Failed to configure ${provider} webhook`,
              details: getErrorMessage(err, 'Unknown error'),
            },
            { status: 500 }
          )
        }
      }
    }

    if (!targetWebhookId && savedWebhook) {
      try {
        PlatformEvents.webhookCreated({
          webhookId: savedWebhook.id,
          workflowId: workflowId,
          provider: provider || 'generic',
          workspaceId: workflowRecord.workspaceId || undefined,
        })
      } catch {
        // Telemetry should not fail the operation
      }

      recordAudit({
        workspaceId: workflowRecord.workspaceId || null,
        actorId: userId,
        actorName: session?.user?.name ?? undefined,
        actorEmail: session?.user?.email ?? undefined,
        action: AuditAction.WEBHOOK_CREATED,
        resourceType: AuditResourceType.WEBHOOK,
        resourceId: savedWebhook.id,
        resourceName: provider || 'generic',
        description: `Created ${provider || 'generic'} webhook`,
        metadata: {
          provider: provider || 'generic',
          workflowId,
          webhookPath: finalPath,
          blockId: blockId || undefined,
        },
        request,
      })

      const wsId = workflowRecord.workspaceId || undefined
      captureServerEvent(
        userId,
        'webhook_trigger_created',
        {
          webhook_id: savedWebhook.id,
          workflow_id: workflowId,
          provider: provider || 'generic',
          workspace_id: wsId ?? '',
        },
        wsId ? { groups: { workspace: wsId } } : undefined
      )
    }

    const status = targetWebhookId ? 200 : 201
    return NextResponse.json({ webhook: savedWebhook }, { status })
  } catch (error: any) {
    if (error instanceof WorkflowLockedError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }
    const unavailable = unavailableFailureResponse(error)
    if (unavailable) {
      logger.warn('Webhook save stopped by an egress outage', {
        error: getErrorMessage(error, 'Unknown error'),
      })
      return unavailable
    }

    logger.error('Error creating/updating webhook', {
      message: error.message,
      stack: error.stack,
    })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
})
