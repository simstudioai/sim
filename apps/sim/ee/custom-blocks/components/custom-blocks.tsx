'use client'

import { useMemo } from 'react'
import { ActivityRow, Badge, EmptyLine } from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import { useParams } from 'next/navigation'
import { ResourceLoadError } from '@/components/resource-states'
import {
  canMutateWorkspaceSettingsSection,
  workspaceRoleCapabilities,
} from '@/components/settings/navigation'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { useSettingsSubview } from '@/components/settings/use-settings-subview'
import { getUserFacingErrorMessage, readableData } from '@/lib/api/client/errors'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import { customBlockIdParam } from '@/app/workspace/[workspaceId]/settings/[section]/search-params'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { getCustomBlockIcon } from '@/blocks/custom/custom-block-icon'
import { CustomBlockDetail } from '@/ee/custom-blocks/components/custom-block-detail'
import { useCanPublishCustomBlock, useCustomBlocks } from '@/hooks/queries/custom-blocks'
import { useWorkspacesQuery } from '@/hooks/queries/workspace'

export function CustomBlocks() {
  const params = useParams()
  const workspaceId = typeof params?.workspaceId === 'string' ? params.workspaceId : undefined
  const workspacePermissions = useUserPermissionsContext()
  const canAdmin = canMutateWorkspaceSettingsSection(
    'custom-blocks',
    workspaceRoleCapabilities(workspacePermissions)
  )
  const { editPausedReason } = workspacePermissions

  const entitlement = useCanPublishCustomBlock(workspaceId)
  const { isPending, failureReason, error: entitlementError, isFetching, refetch } = entitlement
  const canManage = readableData(entitlement)
  const blocksQuery = useCustomBlocks(workspaceId)
  const blocks = readableData(blocksQuery) ?? []
  const { data: workspaces = [] } = useWorkspacesQuery()

  /** Publishing requires admin on a source workspace; viewing remains workspace-scoped. */
  const currentOrgId = useMemo(
    () => workspaces.find((w) => w.id === workspaceId)?.organizationId ?? null,
    [workspaces, workspaceId]
  )
  const canCreate = useMemo(
    () =>
      !!currentOrgId &&
      canAdmin &&
      workspaces.some((w) => w.organizationId === currentOrgId && w.permissions === 'admin'),
    [canAdmin, workspaces, currentOrgId]
  )

  const [searchTerm, setSearchTerm] = useSettingsSearch()
  const subview = useSettingsSubview({
    idParam: customBlockIdParam.key,
    createParam: 'createBlock',
  })
  const isCreating = subview.creating && canCreate

  const query = searchTerm.trim()
  const filtered = useMemo(() => {
    if (!query) return blocks
    const q = query.toLowerCase()
    return blocks.filter((b) => b.name.toLowerCase().includes(q))
  }, [blocks, query])

  /** Open the detail only once the deep-linked id resolves to a loaded block. */
  const selectedBlock = subview.id ? blocks.find((b) => b.id === subview.id) : undefined

  /**
   * The entitlement and the blocks come from one list query. Hold the first paint only for its
   * first attempt, so a valid deep link never flashes the list. Once an attempt fails, its
   * retries (seconds of backoff) show the error instead of a blank page.
   */
  const loadError = entitlementError ?? failureReason
  if (workspaceId && isPending && !loadError) return null

  if (loadError && canManage === undefined) {
    return (
      <SettingsPanel>
        <ResourceLoadError
          message={getUserFacingErrorMessage(loadError, "Couldn't load custom blocks")}
          isRetrying={isFetching}
          onRetry={() => void refetch()}
        />
      </SettingsPanel>
    )
  }

  const refreshErrorState = entitlementError && (
    <ResourceLoadError
      message={getUserFacingErrorMessage(entitlementError, "Couldn't load custom blocks")}
      isRetrying={isFetching}
      onRetry={() => void refetch()}
    />
  )

  if (!canManage) {
    return (
      <SettingsPanel>
        {refreshErrorState}
        <EmptyLine>Custom blocks aren't enabled for your organization</EmptyLine>
      </SettingsPanel>
    )
  }

  if ((isCreating || (selectedBlock && canAdmin)) && workspaceId) {
    return (
      <CustomBlockDetail
        key={isCreating ? 'new' : selectedBlock?.id}
        blockId={isCreating ? null : (selectedBlock?.id ?? null)}
        workspaceId={workspaceId}
        onBack={subview.close}
        onCreated={subview.showCreated}
      />
    )
  }

  return (
    <SettingsPanel
      search={{
        value: searchTerm,
        onChange: setSearchTerm,
        placeholder: 'Search custom blocks…',
      }}
      actions={
        canCreate
          ? [
              {
                label: 'New block',
                icon: Plus,
                variant: 'primary',
                disabled: Boolean(editPausedReason),
                disabledReason: editPausedReason,
                onSelect: subview.create,
              },
            ]
          : []
      }
    >
      {refreshErrorState}
      {query && filtered.length === 0 && blocks.length > 0 ? (
        <EmptyLine>No matching blocks</EmptyLine>
      ) : (
        <SettingsList empty='No custom blocks yet'>
          {filtered.map((cb) => {
            const Icon = getCustomBlockIcon(cb.iconUrl)
            const rowProps = {
              leading: <Icon />,
              title: cb.name,
              detail: cb.description || undefined,
              textMetadata: !cb.enabled ? <Badge>Disabled</Badge> : undefined,
            }
            return canAdmin ? (
              <ActivityRow key={cb.id} {...rowProps} onOpen={() => subview.open(cb.id)} />
            ) : (
              <ActivityRow key={cb.id} {...rowProps} readOnly />
            )
          })}
        </SettingsList>
      )}
    </SettingsPanel>
  )
}
