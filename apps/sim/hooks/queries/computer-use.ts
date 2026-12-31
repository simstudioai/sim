import type { ComputerUseAppPermission } from '@sim/desktop-bridge'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
  organizationComputerUseAvailabilityContract,
  workspaceComputerUseAvailabilityContract,
} from '@/lib/api/contracts/computer-use'
import { getDesktopBridge } from '@/lib/desktop'
import {
  PERMISSION_GROUPS_STALE_TIME,
  permissionGroupKeys,
} from '@/hooks/queries/utils/permission-group-keys'
import { shouldRetrySettingsRead } from '@/hooks/queries/utils/settings-read-retry'

/** The workspace or organization whose permission group governs computer use for its chats. */
export type ComputerUseOwner = { workspaceId: string } | { organizationId: string }

/**
 * Whether the owner's permission group allows computer use, asked of the same use case the chat
 * payload consults. Kept under the permission-group keys so saving a group refreshes it. Disabled
 * without an owner.
 */
export function useComputerUseAvailability(owner: ComputerUseOwner | null) {
  const scope = owner && 'organizationId' in owner ? 'organization' : 'workspace'
  const id = owner ? ('organizationId' in owner ? owner.organizationId : owner.workspaceId) : ''
  return useQuery({
    queryKey: permissionGroupKeys.computerUseAvailability(scope, id),
    queryFn: async ({ signal }) => {
      const { available } =
        scope === 'organization'
          ? await requestJson(organizationComputerUseAvailabilityContract, {
              params: { id },
              signal,
            })
          : await requestJson(workspaceComputerUseAvailabilityContract, { params: { id }, signal })
      return available
    },
    enabled: owner !== null,
    staleTime: PERMISSION_GROUPS_STALE_TIME,
    retry: shouldRetrySettingsRead,
    retryOnMount: true,
  })
}

/** Always re-read on mount: the user grants and revokes apps in the desktop shell. */
const APPROVED_APPS_STALE_TIME = 0

const approvedAppKeys = {
  all: ['computer-use-approved-apps'] as const,
  /** Keyed by the running tool call: one that approves a new app re-reads the list as it ends. */
  list: (activeToolCallId: string | null) => [...approvedAppKeys.all, activeToolCallId] as const,
}

/** The apps computer use may drive on this Mac. Disabled outside the desktop app. */
export function useApprovedComputerUseApps(activeToolCallId: string | null) {
  const bridge = getDesktopBridge()?.computerUse
  return useQuery({
    queryKey: approvedAppKeys.list(activeToolCallId),
    queryFn: async (): Promise<ComputerUseAppPermission[]> => {
      if (!bridge) throw new Error('The desktop app is not available')
      return bridge.listAppPermissions()
    },
    enabled: Boolean(bridge),
    placeholderData: keepPreviousData,
    staleTime: APPROVED_APPS_STALE_TIME,
  })
}

/**
 * Revokes an app's approval, then re-reads the approved list. A read still in flight started
 * before the revoke, so it is cancelled first: refetching would otherwise join it and restore
 * the revoked app.
 */
export function useRevokeComputerUseApp() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (bundleId: string) => {
      const bridge = getDesktopBridge()?.computerUse
      if (!bridge) throw new Error("Couldn't revoke app")
      await bridge.revokeApp(bundleId).catch((error: unknown) => {
        throw new Error("Couldn't revoke app", { cause: error })
      })
    },
    onSettled: async () => {
      await queryClient.cancelQueries({ queryKey: approvedAppKeys.all })
      await queryClient.invalidateQueries({ queryKey: approvedAppKeys.all })
    },
  })
}
