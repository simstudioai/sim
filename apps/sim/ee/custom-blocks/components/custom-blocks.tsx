'use client'

import { useMemo, useState } from 'react'
import { ActivityRow, ChipTag } from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import { getErrorMessage } from '@sim/utils/errors'
import { useParams } from 'next/navigation'
import { useQueryState } from 'nuqs'
import { canMutateWorkspaceSettingsSection } from '@/components/settings/navigation'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import {
  customBlockIdParam,
  customBlockIdUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/[section]/search-params'
import { SettingsEmptyState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { getCustomBlockIcon } from '@/blocks/custom/custom-block-icon'
import { CustomBlockDetail } from '@/ee/custom-blocks/components/custom-block-detail'
import { useCanPublishCustomBlock, useCustomBlocks } from '@/hooks/queries/custom-blocks'
import { useWorkspacesQuery } from '@/hooks/queries/workspace'

export function CustomBlocks() {
  const params = useParams()
  const workspaceId = typeof params?.workspaceId === 'string' ? params.workspaceId : undefined
  const workspacePermissions = useUserPermissionsContext()
  const canAdmin = canMutateWorkspaceSettingsSection('custom-blocks', workspacePermissions)

  const {
    data: canManage,
    isLoading,
    error: entitlementError,
  } = useCanPublishCustomBlock(workspaceId)
  const { data: blocks = [] } = useCustomBlocks(workspaceId)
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
  const [selectedBlockId, setSelectedBlockId] = useQueryState(customBlockIdParam.key, {
    ...customBlockIdParam.parser,
    ...customBlockIdUrlKeys,
  })
  /** The create flow has no entity id and is not deep-linkable — stays local. */
  const [isCreating, setIsCreating] = useState(false)

  const filtered = useMemo(() => {
    if (!searchTerm.trim()) return blocks
    const q = searchTerm.toLowerCase()
    return blocks.filter((b) => b.name.toLowerCase().includes(q))
  }, [blocks, searchTerm])

  /** Open the detail only once the deep-linked id resolves to a loaded block. */
  const selectedBlock = selectedBlockId ? blocks.find((b) => b.id === selectedBlockId) : undefined

  /**
   * Hold the first paint while the blocks query (`isLoading`, shared with
   * `useCanPublishCustomBlock`) loads, so a valid deep link never flashes the
   * list before jumping to it. A dead id still falls back to the list.
   */
  if (isLoading) return null

  if (entitlementError && canManage === undefined) {
    return (
      <SettingsEmptyState>
        {getErrorMessage(entitlementError, 'Failed to load custom block access')}
      </SettingsEmptyState>
    )
  }

  if (!canManage) {
    return (
      <SettingsEmptyState>Custom blocks aren’t enabled for your organization.</SettingsEmptyState>
    )
  }

  if ((isCreating || (selectedBlock && canAdmin)) && workspaceId) {
    return (
      <CustomBlockDetail
        key={isCreating ? 'new' : selectedBlock?.id}
        blockId={isCreating ? null : (selectedBlock?.id ?? null)}
        workspaceId={workspaceId}
        onBack={() => {
          setIsCreating(false)
          void setSelectedBlockId(null, { history: 'replace' })
        }}
      />
    )
  }

  return (
    <SettingsPanel
      search={{
        value: searchTerm,
        onChange: setSearchTerm,
        placeholder: 'Search custom blocks...',
      }}
      actions={
        canCreate
          ? [
              {
                text: 'Create block',
                icon: Plus,
                variant: 'primary',
                onSelect: () => setIsCreating(true),
              },
            ]
          : []
      }
    >
      {blocks.length > 0 && filtered.length === 0 ? (
        <SettingsEmptyState variant='inline'>
          No blocks found matching "{searchTerm}"
        </SettingsEmptyState>
      ) : (
        <SettingsList title={`Blocks (${blocks.length})`} empty='No custom blocks yet'>
          {filtered.map((cb) => {
            const Icon = getCustomBlockIcon(cb.iconUrl)
            const rowProps = {
              leading: <Icon />,
              title: cb.name,
              detail: cb.description || undefined,
              textMetadata: !cb.enabled ? <ChipTag variant='gray'>Disabled</ChipTag> : undefined,
              density: 'comfortable' as const,
            }
            return canAdmin ? (
              <ActivityRow
                key={cb.id}
                {...rowProps}
                onOpen={() => void setSelectedBlockId(cb.id)}
              />
            ) : (
              <ActivityRow key={cb.id} {...rowProps} readOnly />
            )
          })}
        </SettingsList>
      )}
    </SettingsPanel>
  )
}
