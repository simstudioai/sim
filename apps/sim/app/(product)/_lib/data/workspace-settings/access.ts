'use client'

import { useMemo } from 'react'
import { useForkingAvailability } from '@/components/workspace-forking/hooks/use-forking-available'
import { getSubscriptionAccessState } from '@/lib/billing/client/utils'
import type { BooleanPermissionGroupConfigKey } from '@/lib/permission-groups/features'
import { useWorkspaceCapabilities } from '@/app/(product)/_lib/data/workspace-capabilities'
import {
  resolveWorkspaceSettings,
  type WorkspaceSetting,
  type WorkspaceSettingsKey,
  workspaceSettingRestriction,
} from '@/app/(product)/_lib/data/workspace-settings/navigation'
import { useDiscoverAccessRequests } from '@/hooks/queries/access-requests'
import { workspaceFeatureDiscoveryQuery } from '@/hooks/queries/utils/access-request-keys'
import { useWorkspaceHostContextQuery } from '@/hooks/queries/workspace-host'

/**
 * The viewer's Settings in one workspace: the host context every section reads and the sections the
 * legacy sidebar would list for them. `pending` until the host context, request discovery and
 * forking have answered; the permission group follows the shared rule of `useWorkspaceCapabilities`
 * (its defaults allow until it answers), and the API refuses whatever it withholds.
 */
export function useWorkspaceSettings(workspaceId: string) {
  const host = useWorkspaceHostContextQuery(workspaceId)
  const { config } = useWorkspaceCapabilities(workspaceId)
  const discovery = useDiscoverAccessRequests(workspaceFeatureDiscoveryQuery(workspaceId), true)
  const forking = useForkingAvailability(workspaceId)
  const hostContext = host.data
  const groups = useMemo(() => {
    if (!hostContext) return []
    const access = getSubscriptionAccessState(hostContext.ownerBilling)
    return resolveWorkspaceSettings({
      hostContext,
      permissionConfig: config,
      requestable: new Set(
        discovery.data?.entries.flatMap((entry) =>
          entry.target.kind === 'feature' && entry.state === 'requestable'
            ? [entry.target.configKey]
            : []
        )
      ),
      hasUsableEnterpriseAccess: access.hasUsableEnterpriseAccess,
      hasUsableMaxAccess: access.hasUsableMaxAccess,
      forkingAvailable: forking.available,
    })
  }, [hostContext, config, discovery.data, forking.available])
  const pending = host.isPending || discovery.isPending || forking.isLoading
  const status: 'pending' | 'error' | 'ready' = host.isError
    ? 'error'
    : pending
      ? 'pending'
      : 'ready'
  return {
    status,
    hostContext,
    groups,
    retry: () => void host.refetch(),
    section: (key: WorkspaceSettingsKey): WorkspaceSetting | undefined =>
      groups.flatMap((group) => group.items).find((item) => item.key === key),
    /** The request a restricted section offers, and whether the organization takes requests now. */
    restriction: (configKey: string) => ({
      accepting: discovery.data?.enabled ?? false,
      entry: discovery.data?.entries.find(
        (candidate) =>
          candidate.target.kind === 'feature' && candidate.target.configKey === configKey
      ),
    }),
  }
}

/** MCP servers moved to Connect (docs/platform-brief.md L483); the permission flag still withholds them. */
const MCP_RESTRICTION: BooleanPermissionGroupConfigKey = 'disableMcpTools'
const SECRETS_RESTRICTION = workspaceSettingRestriction('secrets')

/**
 * What the viewer's permission group withholds in one workspace from the surfaces that list its MCP
 * servers, skills and secrets outside Settings: the flags Settings hides its MCP and Secrets
 * sections by, and the one that refuses `skills.use`. Read under the shared rule of
 * `useWorkspaceCapabilities`: nothing is withheld until the group answers. `settled` once it has,
 * or with no workspace, for a surface that would rather wait than show a row and withdraw it.
 */
export function useWorkspaceRestrictions(workspaceId: string | undefined) {
  const { policy, config } = useWorkspaceCapabilities(workspaceId)
  const withheld = (key: BooleanPermissionGroupConfigKey | undefined) =>
    Boolean(key && config[key])
  return {
    settled: !workspaceId || !policy.isPending,
    mcp: withheld(MCP_RESTRICTION),
    skills: withheld('disableSkills'),
    secrets: withheld(SECRETS_RESTRICTION),
  }
}

/** What one section may do: its own entry and the workspace's host context, once both are known. */
export function useWorkspaceSettingsSection(workspaceId: string, key: WorkspaceSettingsKey) {
  const settings = useWorkspaceSettings(workspaceId)
  const entry = settings.section(key)
  return {
    hostContext: settings.hostContext,
    canMutate: entry?.canMutate ?? false,
    locked: entry?.locked ?? false,
    permission: settings.hostContext?.viewer.permission,
  }
}
