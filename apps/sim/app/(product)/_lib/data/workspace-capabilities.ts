'use client'

import { useMemo } from 'react'
import {
  createCapabilityGate,
  isModelProviderAllowedBy,
} from '@/lib/permission-groups/capabilities'
import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'
import { useUserPermissionConfig } from '@/ee/access-control/hooks/permission-groups'

/**
 * The viewer's permission group in one workspace, the one way the resource pages read it: the
 * group's config (the defaults until it answers), the capability and model provider gates built
 * from it, and the read itself for its pending state and a retry. The workspace comes from the
 * caller, never the URL. The API enforces every rule again; these only decide what is offered.
 */
export function useWorkspaceCapabilities(workspaceId: string | undefined) {
  const policy = useUserPermissionConfig(workspaceId)
  const config = policy.data?.config ?? DEFAULT_PERMISSION_GROUP_CONFIG
  const isCapabilityAllowed = useMemo(() => createCapabilityGate(config), [config])
  const isModelProviderAllowed = (providerId: string) =>
    isModelProviderAllowedBy(config, providerId)
  return { policy, config, isCapabilityAllowed, isModelProviderAllowed }
}
