'use client'

import { ActivityRow, Chip, toast } from '@sim/emcn'
import { Task } from '@sim/emcn/icons'
import { formatDate } from '@sim/utils/formatting'
import { SettingsPanel } from '@/components/settings/settings-panel'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import {
  type MothershipChatMetadata,
  useOrganizationMothershipChats,
  useRestoreMothershipChat,
} from '@/hooks/queries/mothership-chats'

interface DeletedChatRowProps {
  organizationId: string
  chat: MothershipChatMetadata
}

/** Each row owns its restore mutation, so restoring one chat never resets another's state. */
function DeletedChatRow({ organizationId, chat }: DeletedChatRowProps) {
  const { mutate: restoreChat, isPending } = useRestoreMothershipChat({ organizationId })
  return (
    <ActivityRow
      readOnly
      density='comfortable'
      leading={<Task />}
      title={chat.name}
      detail={chat.deletedAt ? `Deleted ${formatDate(chat.deletedAt)}` : undefined}
      actions={
        <Chip
          disabled={isPending}
          onClick={() => restoreChat(chat.id, { onError: (error) => toast.error(error.message) })}
        >
          {isPending ? 'Restoring...' : 'Restore'}
        </Chip>
      }
    />
  )
}

interface OrganizationRecentlyDeletedProps {
  organizationId: string
}

export function OrganizationRecentlyDeleted({ organizationId }: OrganizationRecentlyDeletedProps) {
  const [search, setSearch] = useSettingsSearch()
  const {
    data: chats = [],
    isLoading,
    error,
    isFetching,
    refetch,
  } = useOrganizationMothershipChats(organizationId, 'archived')
  const searchTerm = search.trim().toLowerCase()
  const filtered = chats
    .filter((chat) => chat.name.toLowerCase().includes(searchTerm))
    .sort(
      (a, b) =>
        (b.deletedAt?.getTime() ?? 0) - (a.deletedAt?.getTime() ?? 0) ||
        a.name.localeCompare(b.name) ||
        a.id.localeCompare(b.id)
    )

  return (
    <SettingsPanel
      search={{ value: search, onChange: setSearch, placeholder: 'Search deleted chats' }}
    >
      {error ? (
        <SettingsQueryErrorState
          error={error}
          fallback='Failed to load deleted chats'
          isRetrying={isFetching}
          onRetry={() => void refetch()}
          variant='inline'
        />
      ) : isLoading ? null : searchTerm && chats.length > 0 && filtered.length === 0 ? (
        <SettingsEmptyState>No chats match your search</SettingsEmptyState>
      ) : (
        <SettingsList title='Deleted chats' empty='No deleted chats'>
          {filtered.map((chat) => (
            <DeletedChatRow key={chat.id} organizationId={organizationId} chat={chat} />
          ))}
        </SettingsList>
      )}
    </SettingsPanel>
  )
}
