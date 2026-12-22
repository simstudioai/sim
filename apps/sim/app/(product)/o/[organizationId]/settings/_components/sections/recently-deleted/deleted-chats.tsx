'use client'

import { ActivityRow } from '@sim/emcn/activity-row'
import { Button } from '@sim/emcn/button'
import { Icon } from '@sim/emcn/icon'
import { SearchField } from '@sim/emcn/search-field'
import { FailureNotice } from '@sim/emcn/status'
import { ControlBar } from '@sim/emcn-platform/control-bar'
import { SettingsList } from '@/app/(product)/_components/settings-parts/settings-list'
import { SectionStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import { useDeletedChats, useRestoreChat } from '@/app/(product)/_lib/data/recently-deleted'

interface RestoreChatButtonProps {
  organizationId: string
  chatId: string
}

/** Each chat restores on its own, so one pending restore never holds another's button. */
function RestoreChatButton({ organizationId, chatId }: RestoreChatButtonProps) {
  const restore = useRestoreChat(organizationId)
  return (
    <Button iconLeft='I055' disabled={restore.pending} onClick={() => restore.run(chatId)}>
      {restore.pending ? 'Restoring…' : 'Restore'}
    </Button>
  )
}

/** The organization's deleted chats, searched by name, newest deletion first. */
export function DeletedChats({ organizationId }: { organizationId: string }) {
  const deleted = useDeletedChats(organizationId)
  return (
    <SectionStack>
      {deleted.hasAny && (
        <ControlBar
          search={
            <SearchField
              variant='quiet'
              label='Search deleted chats'
              placeholder='Search deleted chats…'
              value={deleted.search}
              onValueChange={deleted.setSearch}
            />
          }
        />
      )}
      {deleted.status === 'error' ? (
        <FailureNotice
          message={deleted.error ?? 'Failed to load deleted chats'}
          onRetry={deleted.retry}
        />
      ) : deleted.status === 'pending' ? null : (
        <SettingsList
          title='Deleted chats'
          empty={deleted.hasAny ? 'No matching chats' : 'No deleted chats yet'}
        >
          {deleted.chats.map((chat) => (
            <ActivityRow
              key={chat.id}
              density='comfortable'
              readOnly
              leading={<Icon name='I073' />}
              title={chat.name}
              detail={chat.deleted}
              actions={<RestoreChatButton organizationId={organizationId} chatId={chat.id} />}
            />
          ))}
        </SettingsList>
      )}
    </SectionStack>
  )
}
