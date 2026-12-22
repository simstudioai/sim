import { createLogger } from '@sim/logger'
import { isRecordLike, toRecord } from '@sim/utils/object'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { validateAlphanumericId } from '@/lib/core/security/input-validation'
import { getOAuthToken } from '@/lib/oauth/credential-service'
import {
  getCredentialAccessToken,
  getNotificationUrl,
  getProviderConfig,
} from '@/lib/webhooks/provider-subscription-utils'
import { WebhookDeploymentConfigurationError } from '@/lib/webhooks/providers/errors'
import type {
  DeleteSubscriptionContext,
  EventFilterContext,
  FormatInputContext,
  FormatInputResult,
  SubscriptionContext,
  SubscriptionResult,
  WebhookProviderHandler,
} from '@/lib/webhooks/providers/types'

const logger = createLogger('WebhookProvider:Webflow')

/**
 * The site and collection a Webflow trigger watches, from the trigger's field ids. Webhooks deployed
 * before those fields were renamed store them under `siteId` and `collectionId`. A config that has
 * the current site field is read only by the current names, because one deployed again may still
 * carry an older collection the user has since cleared.
 */
function getWebflowTarget(config: Record<string, unknown>): {
  siteId?: string
  collectionId?: string
} {
  const [siteId, collectionId] = config.triggerSiteId
    ? [config.triggerSiteId, config.triggerCollectionId]
    : [config.siteId, config.collectionId]
  return {
    siteId: siteId as string | undefined,
    collectionId: collectionId as string | undefined,
  }
}

/** The event's data. API v2 nests it under `payload`; older webhooks sent it at the top level. */
function getEventData(body: unknown): Record<string, unknown> {
  const event = toRecord(body)
  return isRecordLike(event.payload) ? event.payload : event
}

export const webflowHandler: WebhookProviderHandler = {
  async createSubscription({
    webhook: webhookRecord,
    userId,
    requestId,
  }: SubscriptionContext): Promise<SubscriptionResult | undefined> {
    try {
      const config = getProviderConfig(webhookRecord)
      const { siteId } = getWebflowTarget(config)
      const { triggerId, formName, credentialId } = config as {
        triggerId?: string
        formName?: string
        credentialId?: string
      }

      if (!siteId) {
        logger.warn('Missing siteId for Webflow webhook creation.', {
          requestId,
          webhookId: webhookRecord.id,
        })
        throw new WebhookDeploymentConfigurationError(
          'Site ID is required to create Webflow webhook'
        )
      }

      const siteIdValidation = validateAlphanumericId(siteId, 'siteId', 100)
      if (!siteIdValidation.isValid) {
        throw new WebhookDeploymentConfigurationError(siteIdValidation.error)
      }

      if (!triggerId) {
        logger.warn('Missing triggerId for Webflow webhook creation.', {
          requestId,
          webhookId: webhookRecord.id,
        })
        throw new WebhookDeploymentConfigurationError(
          'Trigger type is required to create Webflow webhook'
        )
      }

      const accessToken = credentialId
        ? await getCredentialAccessToken(credentialId, requestId)
        : await getOAuthToken(userId, 'webflow')
      if (!accessToken) {
        logger.warn(
          `Could not retrieve Webflow access token for user ${userId}. Cannot create webhook in Webflow.`,
          { requestId }
        )
        throw new Error(
          'Webflow account connection required. Please connect your Webflow account in the trigger configuration and try again.'
        )
      }

      const notificationUrl = getNotificationUrl(webhookRecord)

      const triggerTypeMap: Record<string, string> = {
        webflow_collection_item_created: 'collection_item_created',
        webflow_collection_item_changed: 'collection_item_changed',
        webflow_collection_item_deleted: 'collection_item_deleted',
        webflow_form_submission: 'form_submission',
      }

      const webflowTriggerType = triggerTypeMap[triggerId]
      if (!webflowTriggerType) {
        logger.warn(`Invalid triggerId for Webflow: ${triggerId}`, {
          requestId,
          webhookId: webhookRecord.id,
        })
        throw new Error(`Invalid Webflow trigger type: ${triggerId}`)
      }

      const webflowApiUrl = `https://api.webflow.com/v2/sites/${siteId}/webhooks`

      const requestBody: Record<string, unknown> = {
        triggerType: webflowTriggerType,
        url: notificationUrl,
      }

      if (formName && webflowTriggerType === 'form_submission') {
        requestBody.filter = {
          name: formName,
        }
      }

      const webflowResponse = await outboundFetch(webflowApiUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify(requestBody),
      })

      const responseBody = await webflowResponse.json()

      if (!webflowResponse.ok || responseBody.error) {
        const errorMessage =
          responseBody.message || responseBody.error || 'Unknown Webflow API error'
        logger.error(
          `Failed to create webhook in Webflow for webhook ${webhookRecord.id}. Status: ${webflowResponse.status}`,
          { requestId, message: errorMessage, response: responseBody }
        )
        throw new Error(errorMessage)
      }

      logger.info(`Successfully created webhook in Webflow for webhook ${webhookRecord.id}.`, {
        requestId,
        webflowWebhookId: responseBody.id || responseBody._id,
      })

      return { providerConfigUpdates: { externalId: responseBody.id || responseBody._id } }
    } catch (error: unknown) {
      if (error instanceof WebhookDeploymentConfigurationError) throw error
      const err = error as Error
      logger.error(`Exception during Webflow webhook creation for webhook ${webhookRecord.id}.`, {
        requestId,
        message: err.message,
        stack: err.stack,
      })
      throw error
    }
  },

  async deleteSubscription({
    webhook: webhookRecord,
    requestId,
    strict,
  }: DeleteSubscriptionContext): Promise<void> {
    try {
      const config = getProviderConfig(webhookRecord)
      const externalId = config.externalId as string | undefined

      if (!externalId) {
        logger.warn(
          `Missing externalId for Webflow webhook deletion ${webhookRecord.id}, skipping cleanup`,
          { requestId }
        )
        if (strict) throw new Error('Missing Webflow externalId for webhook deletion')
        return
      }

      const webhookIdValidation = validateAlphanumericId(externalId, 'webhookId', 100)
      if (!webhookIdValidation.isValid) {
        logger.warn('Invalid Webflow webhook ID format, skipping deletion', {
          requestId,
          webhookId: webhookRecord.id,
          externalId: externalId.substring(0, 30),
        })
        if (strict) throw new Error('Invalid Webflow webhook ID for deletion')
        return
      }

      const credentialId = config.credentialId as string | undefined
      if (!credentialId) {
        logger.warn(`Missing credentialId for Webflow webhook deletion ${webhookRecord.id}`, {
          requestId,
        })
        if (strict) throw new Error('Missing Webflow credentialId for webhook deletion')
        return
      }

      const accessToken = await getCredentialAccessToken(credentialId, requestId)
      if (!accessToken) {
        const message = 'Could not retrieve Webflow access token. Cannot delete webhook.'
        logger.warn(message, { requestId, webhookId: webhookRecord.id })
        if (strict) throw new Error(message)
        return
      }

      const webflowApiUrl = `https://api.webflow.com/v2/webhooks/${externalId}`

      const webflowResponse = await outboundFetch(webflowApiUrl, {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          accept: 'application/json',
        },
      })

      if (!webflowResponse.ok && webflowResponse.status !== 404) {
        const responseBody = await webflowResponse.json().catch(() => ({}))
        logger.warn(`Failed to delete Webflow webhook (non-fatal): ${webflowResponse.status}`, {
          requestId,
          response: responseBody,
        })
        if (strict) {
          throw new Error(`Failed to delete Webflow webhook: ${webflowResponse.status}`)
        }
      } else {
        logger.info(`Successfully deleted Webflow webhook ${externalId}`, { requestId })
      }
    } catch (error) {
      logger.warn('Error deleting Webflow webhook (non-fatal)', error, { requestId })
      if (strict) throw error
    }
  },

  async formatInput({ body, webhook }: FormatInputContext): Promise<FormatInputResult> {
    const data = getEventData(body)
    const { triggerId } = toRecord(webhook.providerConfig)
    if (triggerId === 'webflow_form_submission') {
      return {
        input: {
          siteId: data.siteId || '',
          formId: data.formId || '',
          name: data.name || '',
          id: data.id || '',
          submittedAt: data.submittedAt || '',
          data: data.data || {},
          schema: data.schema || [],
          formElementId: data.formElementId || '',
        },
      }
    }
    const { _cid, _id, ...itemFields } = data
    return {
      input: {
        siteId: data.siteId || '',
        collectionId: data.collectionId || _cid || '',
        payload: {
          id: data.id || _id || '',
          cmsLocaleId: data.cmsLocaleId || '',
          lastPublished: data.lastPublished || data['last-published'] || '',
          lastUpdated: data.lastUpdated || data['last-updated'] || '',
          createdOn: data.createdOn || data['created-on'] || '',
          isArchived: data.isArchived || data._archived || false,
          isDraft: data.isDraft || data._draft || false,
          fieldData: data.fieldData || itemFields,
        },
      },
    }
  },

  shouldSkipEvent({ webhook, body, requestId, providerConfig }: EventFilterContext) {
    const { collectionId: configuredCollectionId } = getWebflowTarget(providerConfig)
    if (configuredCollectionId) {
      const { collectionId: payloadCollectionId } = getEventData(body)
      if (payloadCollectionId && payloadCollectionId !== configuredCollectionId) {
        logger.info(
          `Webflow collection '${payloadCollectionId}' doesn't match configured collection '${configuredCollectionId}' for webhook ${webhook.id as string}, skipping`,
          { requestId }
        )
        return true
      }
    }
    return false
  },
}
