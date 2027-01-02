'use client'

import type { ComponentProps } from 'react'
import { ActivityRow, ChipTabs, cn } from '@sim/emcn'
import { Mic, Undo } from '@sim/emcn/icons'
import { formatDate } from '@sim/utils/formatting'
import { ResourceLoadError } from '@/components/resource-states'
import { SettingsList } from '@/components/settings/settings-list'
import { SettingsListPagination } from '@/components/settings/settings-list-pagination'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { SettingsRowActions } from '@/components/settings/settings-row-actions'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import type { RecentlyDeletedItem } from '@/lib/api/contracts/recently-deleted'
import {
  type ColumnOption,
  type SortConfig,
  SortDropdown,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-options'
import { RESOURCE_REGISTRY } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-registry'
import type { MothershipResourceType } from '@/app/workspace/[workspaceId]/home/types'

/** A workspace's deleted kinds, and the organization's meetings. */
type DeletedResourceType = RecentlyDeletedItem['type'] | 'meeting'

export interface DeletedResource<Type extends DeletedResourceType = DeletedResourceType> {
  id: string
  name: string
  type: Type
  /** Absent when the source doesn't record it; the row then omits the date. */
  deletedAt?: Date
  /** The parent folder, for a folder row. */
  parentId: string | null
}

const SORT_OPTIONS: ColumnOption[] = [
  { id: 'deleted', label: 'Deleted' },
  { id: 'name', label: 'Name' },
  { id: 'type', label: 'Type' },
]

const ICON_CLASS = 'size-4 shrink-0'

const RESOURCE_TYPE_TO_MOTHERSHIP: Record<RecentlyDeletedItem['type'], MothershipResourceType> = {
  workflow: 'workflow',
  folder: 'folder',
  workspace_folder: 'filefolder',
  knowledge_folder: 'folder',
  table_folder: 'folder',
  table: 'table',
  knowledge: 'knowledgebase',
  file: 'file',
  chat: 'task',
}

const TYPE_LABEL: Record<DeletedResourceType, string> = {
  workflow: 'Workflow',
  folder: 'Folder',
  workspace_folder: 'File folder',
  knowledge_folder: 'Knowledge folder',
  table_folder: 'Table folder',
  table: 'Table',
  knowledge: 'Knowledge base',
  file: 'File',
  chat: 'Chat',
  meeting: 'Meeting',
}

interface ResourceIconProps {
  resource: DeletedResource
}

function ResourceIcon({ resource }: ResourceIconProps) {
  if (resource.type === 'meeting')
    return <Mic className={cn(ICON_CLASS, 'text-[var(--text-icon)]')} />
  const mothershipType = RESOURCE_TYPE_TO_MOTHERSHIP[resource.type]
  const config = RESOURCE_REGISTRY[mothershipType]
  return config.renderTabIcon(
    { type: mothershipType, id: resource.id, title: resource.name },
    ICON_CLASS
  )
}

/**
 * Restore brings a workflow back but deliberately does NOT re-enable its schedules, webhooks,
 * or chats. Archive overwrites their enabled state without recording what it was, so restoring
 * to a constant would re-enable something the user had deliberately switched off — and a
 * deliberately-disabled schedule or webhook is a common state, not an edge case, so that would
 * be wrong more often than right.
 *
 * Leaving it off is the safe choice; leaving it UNSAID is not. Restoring anything that carries
 * automations says so at the moment of restore, so re-enabling is a known step rather than a
 * silent surprise.
 */
const PAUSED_AUTOMATION_TYPES = new Set<DeletedResourceType>(['workflow', 'folder'])

interface DeletedItemsListProps<Item extends DeletedResource, Tab extends string> {
  search: { value: string; onChange: (value: string) => void; placeholder: string }
  sort: Omit<SortConfig, 'options'>
  /** The type tabs, `All` first; omitted where only one type can be deleted. */
  tabs?: {
    options: readonly { value: Tab; label: string }[]
    value: Tab
    onChange: (tab: Tab) => void
  }
  items: Item[]
  /** What the items are, plural and lowercase, for the empty and load-error lines. */
  noun?: string
  isLoading: boolean
  isPlaceholderData?: boolean
  /** A failed read to report; a failed load-more page is reported by `pagination` instead. */
  loadError: unknown
  /** The failed read leaves nothing to show (see `isBlockingQueryError`). */
  loadBlocked: boolean
  isRetrying: boolean
  onRetry: () => void
  /** A search that matched nothing. */
  showNoResults: boolean
  pagination?: Omit<ComponentProps<typeof SettingsListPagination>, 'fallback'>
  restoringIds: ReadonlySet<string>
  restoredIds: ReadonlySet<string>
  /** Whether the viewer may restore this item. Defaults to every item. */
  canRestore?: (resource: Item) => boolean
  onRestore: (resource: Item) => void
  onView: (resource: Item) => void
}

/**
 * The one Recently deleted page: search, sort, type tabs, then each deleted item with Restore, and
 * View once it is back. The workspace and the organization pages both render it from their own
 * data.
 */
export function DeletedItemsList<Item extends DeletedResource, Tab extends string>({
  search,
  sort,
  tabs,
  items,
  noun = 'items',
  isLoading,
  isPlaceholderData = false,
  loadError,
  loadBlocked,
  isRetrying,
  onRetry,
  showNoResults,
  pagination,
  restoringIds,
  restoredIds,
  canRestore = () => true,
  onRestore,
  onView,
}: DeletedItemsListProps<Item, Tab>) {
  return (
    <SettingsPanel
      search={{
        ...search,
        trailing: (
          <SortDropdown
            edge='end'
            config={{
              ...sort,
              options: tabs ? SORT_OPTIONS : SORT_OPTIONS.filter((option) => option.id !== 'type'),
            }}
          />
        ),
      }}
      tabs={
        tabs && (
          <ChipTabs
            aria-label='Deleted item types'
            options={tabs.options}
            value={tabs.value}
            onChange={tabs.onChange}
          />
        )
      }
    >
      {loadError ? (
        <ResourceLoadError
          message={getUserFacingErrorMessage(loadError, `Couldn't load deleted ${noun}`)}
          isRetrying={isRetrying}
          onRetry={onRetry}
        />
      ) : null}
      {loadBlocked || (isLoading && items.length === 0) ? null : (
        <div className={cn(isPlaceholderData && 'opacity-50 transition-opacity')}>
          <SettingsList empty={showNoResults ? `No matching ${noun}` : `No deleted ${noun} yet`}>
            {items.map((resource) => {
              const isRestoring = restoringIds.has(resource.id)
              const isRestored = restoredIds.has(resource.id)
              const restorable = canRestore(resource)

              const shared = {
                leading: <ResourceIcon resource={resource} />,
                title: resource.name,
                /** The type names the row only where the page lists more than one. */
                detail:
                  [
                    tabs ? TYPE_LABEL[resource.type] : null,
                    resource.deletedAt ? `Deleted ${formatDate(resource.deletedAt)}` : null,
                  ]
                    .filter(Boolean)
                    .join(' \u00b7 ') || undefined,
              }

              if (restorable && isRestored && !isRestoring)
                return (
                  <ActivityRow
                    key={resource.id}
                    {...shared}
                    textMetadata={
                      PAUSED_AUTOMATION_TYPES.has(resource.type)
                        ? 'Restored \u00b7 schedules and webhooks stay paused'
                        : 'Restored'
                    }
                    onOpen={() => onView(resource)}
                  />
                )

              return (
                <ActivityRow
                  key={resource.id}
                  readOnly
                  {...shared}
                  actions={
                    restorable ? (
                      <SettingsRowActions
                        subject={resource.name}
                        actions={[
                          {
                            id: 'restore',
                            label: isRestoring ? 'Restoring…' : 'Restore',
                            icon: Undo,
                            primary: true,
                            disabled: isRestoring || isPlaceholderData,
                            onSelect: () => onRestore(resource),
                          },
                        ]}
                      />
                    ) : null
                  }
                />
              )
            })}
          </SettingsList>
          {pagination && (
            <SettingsListPagination
              {...pagination}
              fallback={`Couldn't load more deleted ${noun}`}
            />
          )}
        </div>
      )}
    </SettingsPanel>
  )
}
