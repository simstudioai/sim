'use client'

import { useCallback, useMemo } from 'react'
import type { ResourceScope } from '@/lib/core/resource-scope'
import { useDiscoverAccessRequests } from '@/hooks/queries/access-requests'
import { knowledgeConnectorDiscoveryQuery } from '@/hooks/queries/utils/access-request-keys'
import { usePermissionConfig } from '@/hooks/use-permission-config'

interface UseKnowledgeConnectorAccessProps {
  scope: ResourceScope
  /** Whether to look up what can be requested; off while nothing on screen offers connectors. */
  enabled?: boolean
}

interface RequestableConnector {
  type: string
  pendingRequestId: string | null
  pendingRequestByAnother: boolean
}

/**
 * Which knowledge base connectors the viewer can set up and which they can request, for both the
 * picker and the controls that open it. No connector is ever both. Asks the server only when the
 * viewer's group withholds some.
 *
 * The permission config and the request catalog refresh separately, so a connector counts as
 * allowed as soon as either says so: one approved while the picker is open moves straight from
 * request to setup. The server checks again on create.
 */
export function useKnowledgeConnectorAccess({
  scope,
  enabled = true,
}: UseKnowledgeConnectorAccessProps) {
  const { config, isCapabilityAllowed } = usePermissionConfig()
  const canUseKnowledge = isCapabilityAllowed('knowledge.use')
  const withholdsConnectors = canUseKnowledge && config.allowedKnowledgeConnectors !== null
  const discovery = useDiscoverAccessRequests(
    knowledgeConnectorDiscoveryQuery(scope),
    enabled && withholdsConnectors
  )
  const discovered = enabled && withholdsConnectors ? discovery.data : undefined
  /** Counts errors because a refetch clears `isError`, which would close the picker on a retry. */
  const hasFailed =
    enabled && withholdsConnectors && !discovery.data && discovery.errorUpdateCount > 0

  const { approved, requestable } = useMemo(() => {
    const approved = new Set<string>()
    const requestable: RequestableConnector[] = []
    for (const {
      target,
      state,
      pendingRequestId,
      pendingRequestByAnother,
    } of discovered?.entries ?? []) {
      if (target.kind !== 'knowledge_connector') continue
      if (state === 'allowed') approved.add(target.id)
      else if (
        state === 'requestable' &&
        !isCapabilityAllowed('knowledge.connectors', target.id) &&
        /** A paused organization takes no new request, but an earlier one can still be followed. */
        (discovered?.enabled || pendingRequestId)
      ) {
        requestable.push({ type: target.id, pendingRequestId, pendingRequestByAnother })
      }
    }
    return { approved, requestable }
  }, [discovered, isCapabilityAllowed])

  const isAvailable = useCallback(
    (type: string) => isCapabilityAllowed('knowledge.connectors', type) || approved.has(type),
    [isCapabilityAllowed, approved]
  )

  return {
    isAvailable,
    requestable,
    /** Whether the picker has something to offer, a retry included when the catalog fails to load. */
    hasChoices:
      canUseKnowledge &&
      (config.allowedKnowledgeConnectors?.length !== 0 ||
        approved.size > 0 ||
        requestable.length > 0 ||
        hasFailed),
    hasFailed,
    discovery,
  }
}
