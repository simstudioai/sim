'use client'

import { ActivityRow, EmptyLine } from '@sim/emcn'
import { Plus, Wrench } from '@sim/emcn/icons'
import dynamic from 'next/dynamic'
import { useParams } from 'next/navigation'
import { QueryLoadError } from '@/components/resource-states'
import {
  canMutateWorkspaceSettingsSection,
  workspaceRoleCapabilities,
} from '@/components/settings/navigation'
import type { SettingsAction } from '@/components/settings/settings-header'
import { SettingsList } from '@/components/settings/settings-list'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { useSettingsSubview } from '@/components/settings/use-settings-subview'
import { readableData } from '@/lib/api/client/errors'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-context'
import {
  customToolCreateParam,
  customToolIdParam,
} from '@/app/workspace/[workspaceId]/settings/[section]/search-params'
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
  const hasEditRole = canMutateWorkspaceSettingsSection(
    'custom-tools',
    workspaceRoleCapabilities(workspacePermissions)
  )
  const { editPausedReason } = workspacePermissions

  const customTools = useCustomTools(workspaceId)
  const { isPending, isPlaceholderData, isFetching, error, refetch } = customTools
  const data = readableData(customTools)
  const tools = data ?? []
  // Placeholder data is another workspace's tools reading as success — treat it as
  // loading, or a deep-linked id resolves against the workspace the user just left.
  const isLoading = isPending || isPlaceholderData

  const [searchTerm, setSearchTerm] = useSettingsSearch()
  const subview = useSettingsSubview({
    idParam: customToolIdParam.key,
    createParam: customToolCreateParam.key,
  })
  const selectedToolId = subview.id
  const isCreating = subview.creating && canEdit

  const selectedTool = selectedToolId ? tools.find((t) => t.id === selectedToolId) : undefined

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

  const actions: SettingsAction[] =
    hasEditRole && !isLoading && data !== undefined
      ? [
          {
            label: 'New tool',
            icon: Plus,
            variant: 'primary',
            disabled: Boolean(editPausedReason),
            disabledReason: editPausedReason,
            onSelect: subview.create,
            onPrefetch: () => void loadCustomToolDetail(),
          },
        ]
      : []

  /**
   * Hold the first paint while a deep-linked id could still resolve, so a valid
   * link never flashes the list before jumping to it. A dead id still falls back
   * to the list.
   */
  if ((selectedToolId !== null || isCreating) && isLoading) return null

  if ((isCreating && data) || selectedTool) {
    return (
      <CustomToolDetail
        key={isCreating ? 'new' : selectedTool?.id}
        workspaceId={workspaceId}
        tool={isCreating ? null : (selectedTool ?? null)}
        readOnly={!canEdit}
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
        placeholder: 'Search tools…',
      }}
      actions={actions}
    >
      {error && (
        <QueryLoadError query={{ error, isFetching, refetch }} fallback="Couldn't load tools" />
      )}
      {!data || isLoading ? null : showNoResults ? (
        <EmptyLine>No matching tools</EmptyLine>
      ) : (
        <SettingsList empty='No custom tools yet'>
          {filteredTools.map((tool) => (
            <ActivityRow
              key={tool.id}
              leading={<Wrench />}
              title={tool.title || 'Unnamed tool'}
              detail={tool.schema?.function?.description || undefined}
              onOpen={() => subview.open(tool.id)}
            />
          ))}
        </SettingsList>
      )}
    </SettingsPanel>
  )
}
