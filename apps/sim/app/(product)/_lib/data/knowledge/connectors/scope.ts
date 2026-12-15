'use client'

import { useMemo } from 'react'
import type { IntegrationAvailabilityResponse } from '@/lib/api/contracts/common'
import { type ResourceScope, resourceScopeFromOwner } from '@/lib/core/resource-scope'
import { hasWorkspaceMaxConnectorAccess } from '@/lib/knowledge/connectors/entitlements'
import { allowlistDenies } from '@/lib/permission-groups/capabilities'
import { useOrganization } from '@/app/(product)/_lib/data/organization'
import {
  useWorkspaceCapabilities,
  useWorkspaceRole,
} from '@/app/(product)/_lib/data/workspace-capabilities'
import { useIntegrationAvailability } from '@/hooks/queries/integration-availability'
import { useWorkspaceHostContextQuery } from '@/hooks/queries/workspace-host'

type OrganizationScope = Extract<ResourceScope, { kind: 'organization' }>

/**
 * Where the connector forms work (a workspace's knowledge bases or an organization's Search
 * sources): who may administer connectors there, and which connection methods its plan and
 * features offer.
 */
export interface ConnectorScope {
  scope: ResourceScope
  canAdmin: boolean
  memberAccessAvailable: boolean
  mirroredAccessAvailable: boolean
  /** Whether the Live sync interval is available. */
  hasMaxAccess: boolean
}

/** A connector scope a new connector is set up in, with what the viewer's group allows there. */
export interface ConnectorSetupScope extends ConnectorScope {
  /** Whether the viewer's group lets them connect a new account of their own. */
  canConnectAccount: boolean
  /** Whether the viewer's group allows this source. */
  allowsConnector: (connectorType: string) => boolean
}

/** A workspace's connector scope, from its host context, the viewer's role and their group. */
export function useWorkspaceConnectorScope(workspaceId: string): ConnectorSetupScope {
  const host = useWorkspaceHostContextQuery(workspaceId).data
  const role = useWorkspaceRole(workspaceId)
  const { isCapabilityAllowed } = useWorkspaceCapabilities(workspaceId)
  const scope = useMemo<ResourceScope>(() => resourceScopeFromOwner({ workspaceId }), [workspaceId])
  return {
    scope,
    canAdmin: Boolean(host) && role.canAdmin,
    memberAccessAvailable: host?.features?.knowledgeMemberAccess === true,
    mirroredAccessAvailable: host?.features?.knowledgeSourceMirroredAccess === true,
    hasMaxAccess: host ? hasWorkspaceMaxConnectorAccess(host.ownerBilling) : false,
    canConnectAccount: isCapabilityAllowed('credentials.personal'),
    allowsConnector: (connectorType) => isCapabilityAllowed('knowledge.connectors', connectorType),
  }
}

/** An organization's Search connector scope, from the server-resolved organization in the shell. */
export function useOrganizationConnectorScope(scope: OrganizationScope): ConnectorScope {
  const { organization, viewer, searchAccess } = useOrganization()
  const own = scope.organizationId === organization.id
  return {
    scope,
    canAdmin: own && viewer.isAdmin,
    memberAccessAvailable: own && searchAccess.memberScoped,
    mirroredAccessAvailable: own && searchAccess.sourceMirrored,
    hasMaxAccess: false,
  }
}

interface OrganizationConnectorPolicy {
  /** Whether the viewer may connect a new account of their own. */
  canConnectAccount: boolean
  /** The organization policy's connector allowlist; `null` allows any connector. */
  allowedConnectors: readonly string[] | null
}

/** An organization's Search connector scope for a new source, with the policy the caller read. */
export function useOrganizationConnectorSetupScope(
  scope: OrganizationScope,
  { canConnectAccount, allowedConnectors }: OrganizationConnectorPolicy
): ConnectorSetupScope {
  return {
    ...useOrganizationConnectorScope(scope),
    canConnectAccount,
    allowsConnector: (connectorType) => !allowlistDenies(allowedConnectors, connectorType),
  }
}

/**
 * The deployment's integration availability, keyed by lowercased block type, and which OAuth
 * services it can complete: what decides whether a connector may use member or administrator access.
 */
export function useConnectorAvailability() {
  const query = useIntegrationAvailability()
  const integrationAvailability = useMemo(
    () =>
      new Map<string, IntegrationAvailabilityResponse>(
        (query.data?.integrationAvailability ?? []).map((entry) => [
          entry.type.toLowerCase(),
          entry,
        ])
      ),
    [query.data?.integrationAvailability]
  )
  const oauthServiceAvailability = useMemo(
    () =>
      new Map(
        (query.data?.oauthServiceAvailability ?? []).map(({ providerId, available }) => [
          providerId.toLowerCase(),
          available,
        ])
      ),
    [query.data?.oauthServiceAvailability]
  )
  return {
    integrationAvailability,
    oauthServiceAvailability,
    isReady: query.isSuccess,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error,
    refetch: () => void query.refetch(),
  }
}
