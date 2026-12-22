'use client'

import { useState } from 'react'
import { ActivityRow } from '@sim/emcn'
import { Plus, Wrench } from '@sim/emcn/icons'
import dynamic from 'next/dynamic'
import { useParams } from 'next/navigation'
import { useQueryState } from 'nuqs'
import { canMutateWorkspaceSettingsSection } from '@/components/settings/navigation'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import {
  customToolIdParam,
  customToolIdUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/[section]/search-params'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import type { SettingsAction } from '@/app/workspace/[workspaceId]/settings/components/settings-header/settings-header'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { useCustomTools } from '@/hooks/queries/custom-tools'

/**
 * The editor reaches the code-generation and tag-dropdown tooling, which pulls in the block
 * registry. Loaded on open (or on Add-chip intent), so the list does not download it. `loading`
 * gives it its own boundary: opening is a plain state update, and the section page has no
 * boundary of its own.
 */
const loadCustomToolDetail = () =>
  import('@/app/workspace/[workspaceId]/settings/components/custom-tools/components/custom-tool-detail')
const CustomToolDetail = dynamic(() => loadCustomToolDetail().then((m) => m.CustomToolDetail), {
  loading: () => null,
})

export function CustomTools() {
  const params = useParams()
  const workspaceId = params.workspaceId as string
  const workspacePermissions = useUserPermissionsContext()
  const canEdit = canMutateWorkspaceSettingsSection('custom-tools', workspacePermissions)

  const { data, isPending, isPlaceholderData, isFetching, error, refetch } =
    useCustomTools(workspaceId)
  const tools = data ?? []
  // Placeholder data is another workspace's tools reading as success — treat it as
  // loading, or a deep-linked id resolves against the workspace the user just left.
  const isLoading = isPending || isPlaceholderData

  const [searchTerm, setSearchTerm] = useSettingsSearch()
  const [selectedToolId, setSelectedToolId] = useQueryState(customToolIdParam.key, {
    ...customToolIdParam.parser,
    ...customToolIdUrlKeys,
  })
  /** The create flow has no entity id and is not deep-linkable — stays local. */
  const [isCreating, setIsCreating] = useState(false)

  const selectedTool = selectedToolId ? tools.find((t) => t.id === selectedToolId) : undefined

  const closeDetail = () => {
    setIsCreating(false)
    void setSelectedToolId(null, { history: 'replace' })
  }

  const filteredTools = tools.filter((tool) => {
    if (!searchTerm.trim()) return true
    const searchLower = searchTerm.toLowerCase()
    return (
      tool.title.toLowerCase().includes(searchLower) ||
      tool.schema?.function?.name?.toLowerCase().includes(searchLower) ||
      tool.schema?.function?.description?.toLowerCase().includes(searchLower)
    )
  })

  const showNoResults = searchTerm.trim() && filteredTools.length === 0 && tools.length > 0

  const actions: SettingsAction[] = canEdit
    ? [
        {
          text: 'Add tool',
          icon: Plus,
          variant: 'primary',
          onSelect: () => setIsCreating(true),
          onPrefetch: () => void loadCustomToolDetail(),
          disabled: isLoading,
        },
      ]
    : []

  /**
   * Hold the first paint while a deep-linked id could still resolve, so a valid
   * link never flashes the list before jumping to it. A dead id still falls back
   * to the list.
   */
  if (selectedToolId !== null && isLoading) return null

  if ((isCreating && canEdit) || selectedTool) {
    return (
      <CustomToolDetail
        key={isCreating ? 'new' : selectedTool?.id}
        workspaceId={workspaceId}
        tool={isCreating ? null : (selectedTool ?? null)}
        readOnly={!canEdit}
        onBack={closeDetail}
        onCreated={(toolId) => {
          setIsCreating(false)
          void setSelectedToolId(toolId)
        }}
      />
    )
  }

  return (
    <SettingsPanel
      search={{
        value: searchTerm,
        onChange: setSearchTerm,
        placeholder: 'Search tools...',
        disabled: isLoading,
      }}
      actions={actions}
    >
      {error && data === undefined ? (
        <SettingsQueryErrorState
          error={error}
          fallback='Failed to load tools'
          isRetrying={isFetching}
          onRetry={() => void refetch()}
        />
      ) : isLoading ? null : showNoResults ? (
        <SettingsEmptyState variant='inline'>
          No tools found matching "{searchTerm}"
        </SettingsEmptyState>
      ) : (
        <SettingsList title='Custom tools' empty='No custom tools yet'>
          {filteredTools.map((tool) => (
            <ActivityRow
              key={tool.id}
              density='comfortable'
              leading={<Wrench />}
              title={tool.title || 'Unnamed tool'}
              detail={tool.schema?.function?.description || undefined}
              onOpen={() => void setSelectedToolId(tool.id)}
            />
          ))}
        </SettingsList>
      )}
    </SettingsPanel>
  )
}
