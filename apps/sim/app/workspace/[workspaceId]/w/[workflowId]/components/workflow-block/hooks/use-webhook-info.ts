import { useCallback } from 'react'
import { createLogger } from '@sim/logger'
import { capabilityDeniedBy } from '@/lib/permission-groups/capabilities'
import {
  readWebhookDisableReason,
  type WebhookDisableReason,
} from '@/lib/webhooks/polling/disable-reasons'
import {
  describeSubscriptionActivationFailure,
  parseSubscriptionActivationFailure,
} from '@/lib/webhooks/subscription-activation'
import { getBlock } from '@/blocks'
import { useUserPermissionConfig } from '@/ee/access-control/hooks/permission-groups'
import { useReactivateWebhook, useWebhookQuery } from '@/hooks/queries/webhooks'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'
import { useSubBlockStore } from '@/stores/workflows/subblock/store'
import { isGenericWebhookTrigger } from '@/triggers/constants'

const logger = createLogger('useWebhookInfo')

/**
 * Return type for the useWebhookInfo hook
 */
export interface UseWebhookInfoReturn {
  /** Whether the webhook is configured with provider and path */
  isWebhookConfigured: boolean
  /** The webhook provider identifier */
  webhookProvider: string | undefined
  /** The webhook path */
  webhookPath: string | undefined
  /** Whether the webhook is disabled */
  isDisabled: boolean
  /** Why Sim turned the webhook off; null when it is on, or a person turned it off */
  disabledReason: WebhookDisableReason | null
  /** What to tell the viewer when the provider never confirmed the deployed webhook */
  unverifiedMessage: string | undefined
  /** Turns the disabled webhook back on; absent when it is on or the viewer's permission group withholds it */
  reactivate: (() => void) | undefined
}

/**
 * Custom hook for managing webhook information for a block
 *
 * @param blockId - The ID of the block
 * @param workflowId - The current workflow ID
 * @param workspaceId - The workspace whose permission group governs reactivation
 * @param deploysTrigger - Whether the block deploys as a trigger, so its deployment owns a webhook row
 * @returns Webhook configuration status and details
 */
export function useWebhookInfo(
  blockId: string,
  workflowId: string,
  workspaceId: string,
  deploysTrigger: boolean
): UseWebhookInfoReturn {
  const activeWorkflowId = useWorkflowRegistry((state) => state.activeWorkflowId)

  const isWebhookConfigured = useSubBlockStore(
    useCallback(
      (state) => {
        const blockValues = state.workflowValues[activeWorkflowId || '']?.[blockId]
        return !!(blockValues?.webhookProvider && blockValues?.webhookPath)
      },
      [activeWorkflowId, blockId]
    )
  )

  const webhookProvider = useSubBlockStore(
    useCallback(
      (state) => {
        if (!activeWorkflowId) return undefined
        const value = state.workflowValues[activeWorkflowId]?.[blockId]?.webhookProvider
        if (typeof value === 'object' && value !== null && 'value' in value) {
          return (value as { value?: unknown }).value as string | undefined
        }
        return value as string | undefined
      },
      [activeWorkflowId, blockId]
    )
  )

  const webhookPath = useSubBlockStore(
    useCallback(
      (state) => {
        if (!activeWorkflowId) return undefined
        return state.workflowValues[activeWorkflowId]?.[blockId]?.webhookPath as string | undefined
      },
      [activeWorkflowId, blockId]
    )
  )

  const hasWebhook = isWebhookConfigured || deploysTrigger
  const { data: webhook } = useWebhookQuery(workflowId, blockId, hasWebhook)
  const isDisabled = hasWebhook && webhook?.isActive === false
  const disabledReason = hasWebhook
    ? readWebhookDisableReason(webhook?.isActive, webhook?.disabledReason)
    : null
  const webhookId = isDisabled ? webhook?.id : undefined
  const activationFailure = hasWebhook
    ? parseSubscriptionActivationFailure(webhook?.subscriptionActivationFailure)
    : null

  const { data: permissions } = useUserPermissionConfig(isDisabled ? workspaceId : undefined)
  const canReactivate =
    !isGenericWebhookTrigger({
      provider: webhookProvider,
      triggerId: webhook?.providerConfig?.triggerId,
    }) || !capabilityDeniedBy('triggers.webhook', permissions?.config ?? null)

  const { mutate: reactivateMutate } = useReactivateWebhook()
  const reactivateWebhook = useCallback(() => {
    if (!webhookId) return
    reactivateMutate(
      { webhookId, workflowId, blockId },
      { onError: (error) => logger.error('Error reactivating webhook:', error) }
    )
  }, [reactivateMutate, webhookId, workflowId, blockId])

  return {
    isWebhookConfigured,
    webhookProvider,
    webhookPath,
    isDisabled,
    disabledReason,
    unverifiedMessage:
      activationFailure && webhook?.provider
        ? describeSubscriptionActivationFailure(
            activationFailure,
            getBlock(webhook.provider)?.name ?? webhook.provider
          )
        : undefined,
    reactivate: webhookId && canReactivate ? reactivateWebhook : undefined,
  }
}
