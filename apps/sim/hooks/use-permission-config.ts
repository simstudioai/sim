'use client'

import { useMemo } from 'react'
import { useParams } from 'next/navigation'
import type { IntegrationAvailabilityResponse } from '@/lib/api/contracts/common'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { resolveIntegrationAccess } from '@/lib/integrations/access'
import {
  allowlistDenies,
  createCapabilityGate,
  type IsCapabilityAllowed,
} from '@/lib/permission-groups/capabilities'
import {
  DEFAULT_PERMISSION_GROUP_CONFIG,
  type PermissionGroupConfig,
} from '@/lib/permission-groups/fields'
import { createModelAccessGate } from '@/lib/permission-groups/model-access'
import { asModelVendorId } from '@/lib/permission-groups/model-vendors'
import { createToolAccessGate } from '@/lib/permission-groups/operation-access'
import { useUserPermissionConfig } from '@/ee/access-control/hooks/permission-groups'
import {
  type IntegrationAccessPolicyState,
  useIntegrationAccessPolicy,
} from '@/hooks/use-integration-access'
import { isGenericWebhookTrigger } from '@/triggers/constants'

export interface PermissionConfigResult {
  config: PermissionGroupConfig
  isLoading: boolean
  isPermissionFetching: boolean
  isPermissionReady: boolean
  refetchPermissionConfig: ReturnType<typeof useUserPermissionConfig>['refetch']
  isInPermissionGroup: boolean
  /**
   * The blocks the viewer may add: integrations the group allows, without the
   * Generic Webhook trigger when the group withholds webhook triggers. For the
   * add surfaces only (toolbar, search, tool pickers), never blocks already on
   * the canvas.
   */
  filterBlocks: <T extends { type: string }>(blocks: T[]) => T[]
  /**
   * Whether the viewer may use a capability, decided by the rule the server
   * refuses with. A page leaves out any action or option this denies, so nobody
   * is offered something that can only fail. Allows everything while the config
   * loads, like the other predicates here.
   */
  isCapabilityAllowed: IsCapabilityAllowed
  /** Whether the group allows a chat model provider or a vendor of other models, such as Cohere. */
  isModelProviderAllowed: (providerId: string) => boolean
  /**
   * Whether a block's integration access is `available`. Fails open while the
   * policies load, as the workflow toolbar and tool pickers always have; a
   * surface listing integrations reads `useIntegrationAccess` instead.
   */
  isBlockAllowed: (blockType: string) => boolean
  /** Presentation-only hint; request creation revalidates the deployed public catalog. */
  isBlockRequestable: (blockType: string) => boolean
  /**
   * Whether a model is usable at all: allowed by the model denylist *and* by
   * the provider allowlist. Both gates apply to every model field, so this is
   * the only model predicate the interface exposes.
   */
  isModelUsable: (model: string) => boolean
  isToolAllowed: (toolId: string) => boolean
  isInvitationsDisabled: boolean
  /**
   * Whether inviting people to this workspace is withheld: only when no invitation could succeed.
   * Where the viewer's group requires approval, invitations become requests, except that an
   * organization owner or admin adds existing members directly; their inviting anyone else still
   * depends on `invitations.send`, checked per address.
   */
  isWorkspaceInvitationsDisabled: boolean
  isPublicApiDisabled: boolean
  integrationAvailability: ReadonlyMap<string, IntegrationAvailabilityResponse>
  oauthServiceAvailability: ReadonlyMap<string, boolean>
  isIntegrationAvailabilityLoading: boolean
  isIntegrationAvailabilityFetching: boolean
  isIntegrationAvailabilityReady: boolean
  integrationAvailabilityError: Error | null
  refetchIntegrationAvailability: IntegrationAccessPolicyState['refetchAvailability']
}

export function usePermissionConfig(): PermissionConfigResult {
  const params = useParams()
  const deployment = useDeploymentShape()
  const workspaceId = typeof params?.workspaceId === 'string' ? params.workspaceId : undefined

  const {
    data: permissionData,
    isLoading: isPermissionLoading,
    isFetching: isPermissionFetching,
    isSuccess: isPermissionReady,
    refetch: refetchPermissionConfig,
  } = useUserPermissionConfig(workspaceId)
  const {
    policy,
    isReady: isIntegrationAccessReady,
    oauthServiceAvailability,
    isAvailabilityLoading: isIntegrationAvailabilityLoading,
    isAvailabilityFetching: isIntegrationAvailabilityFetching,
    isAvailabilityReady: isIntegrationAvailabilityReady,
    availabilityError: integrationAvailabilityError,
    refetchAvailability: refetchIntegrationAvailability,
  } = useIntegrationAccessPolicy(workspaceId)

  const isLoading = isPermissionLoading || isIntegrationAvailabilityLoading

  const config = useMemo(() => {
    if (!permissionData?.config) {
      return DEFAULT_PERMISSION_GROUP_CONFIG
    }
    return permissionData.config
  }, [permissionData])

  const isInPermissionGroup = !!permissionData?.permissionGroupId

  /**
   * The effective allowlist (group ∩ deployment) in the resolved vocabulary, so
   * a policy naming a retired id still permits its successor. Server gates
   * intersect with the same helper, so what this hook shows and what the server
   * permits cannot disagree.
   */
  const mergedAllowedIntegrations = useMemo(
    () => (policy.allowlist === null ? null : [...policy.allowlist]),
    [policy.allowlist]
  )

  const isBlockAllowed = useMemo(
    () => (blockType: string) => resolveIntegrationAccess(blockType, policy) === 'available',
    [policy]
  )

  const isBlockRequestable = useMemo(
    () => (blockType: string) =>
      isIntegrationAccessReady && resolveIntegrationAccess(blockType, policy) === 'requestable',
    [isIntegrationAccessReady, policy]
  )

  const isModelUsable = useMemo(
    () =>
      createModelAccessGate({
        deniedModels: config.deniedModels,
        allowedModelProviders: config.allowedModelProviders,
      }),
    [config.deniedModels, config.allowedModelProviders]
  )

  const isToolAllowed = useMemo(
    () => createToolAccessGate(config.deniedTools),
    [config.deniedTools]
  )

  const isCapabilityAllowed = useMemo(() => createCapabilityGate(config), [config])

  const filterBlocks = useMemo(() => {
    const webhookTriggersWithheld = !isCapabilityAllowed('triggers.webhook')
    return <T extends { type: string }>(blocks: T[]): T[] =>
      blocks.filter(
        (block) =>
          isBlockAllowed(block.type) &&
          !(webhookTriggersWithheld && isGenericWebhookTrigger({ triggerId: block.type }))
      )
  }, [isBlockAllowed, isCapabilityAllowed])

  const isModelProviderAllowed = useMemo(
    () => (providerId: string) => {
      const vendor = asModelVendorId(providerId)
      return vendor
        ? !config.deniedModelVendors.includes(vendor)
        : !allowlistDenies(config.allowedModelProviders, providerId)
    },
    [config.allowedModelProviders, config.deniedModelVendors]
  )

  const isInvitationsDisabled =
    Boolean(deployment.invitationsDisabled) || !isCapabilityAllowed('invitations.send')
  const invitationApproval = permissionData?.invitationApproval
  const isWorkspaceInvitationsDisabled =
    Boolean(deployment.invitationsDisabled) ||
    invitationApproval === 'unavailable' ||
    (invitationApproval === 'none'
      ? !isCapabilityAllowed('invitations.send')
      : !isCapabilityAllowed('invitations.workspace'))
  const isPublicApiDisabled =
    Boolean(deployment.publicApiDisabled) || !isCapabilityAllowed('public_api.use')

  const mergedConfig = useMemo(
    () => ({ ...config, allowedIntegrations: mergedAllowedIntegrations }),
    [config, mergedAllowedIntegrations]
  )

  return useMemo(
    () => ({
      config: mergedConfig,
      isLoading,
      isPermissionFetching,
      isPermissionReady,
      refetchPermissionConfig,
      isInPermissionGroup,
      filterBlocks,
      isCapabilityAllowed,
      isModelProviderAllowed,
      isBlockAllowed,
      isBlockRequestable,
      isModelUsable,
      isToolAllowed,
      isInvitationsDisabled,
      isWorkspaceInvitationsDisabled,
      isPublicApiDisabled,
      integrationAvailability: policy.availability,
      oauthServiceAvailability,
      isIntegrationAvailabilityLoading,
      isIntegrationAvailabilityFetching,
      isIntegrationAvailabilityReady,
      integrationAvailabilityError,
      refetchIntegrationAvailability,
    }),
    [
      mergedConfig,
      isLoading,
      isPermissionFetching,
      isPermissionReady,
      refetchPermissionConfig,
      isInPermissionGroup,
      filterBlocks,
      isCapabilityAllowed,
      isModelProviderAllowed,
      isBlockAllowed,
      isBlockRequestable,
      isModelUsable,
      isToolAllowed,
      isInvitationsDisabled,
      isWorkspaceInvitationsDisabled,
      isPublicApiDisabled,
      policy.availability,
      oauthServiceAvailability,
      isIntegrationAvailabilityLoading,
      isIntegrationAvailabilityFetching,
      isIntegrationAvailabilityReady,
      integrationAvailabilityError,
      refetchIntegrationAvailability,
    ]
  )
}
