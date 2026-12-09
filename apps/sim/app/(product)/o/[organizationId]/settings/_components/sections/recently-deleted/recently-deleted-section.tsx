'use client'

import { Button } from '@sim/emcn/button'
import { EmptyState } from '@sim/emcn/empty-state'
import { Icon } from '@sim/emcn/icon'
import { SearchField } from '@sim/emcn/search-field'
import { FailureNotice } from '@sim/emcn/status'
import { ControlBar } from '@/app/(product)/_components/control-bar/control-bar'
import { SettingsPageHeader } from '@/app/(product)/_components/settings-parts/settings-page'
import { SectionStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import {
  SettingsRow,
  SettingsSection,
} from '@/app/(product)/_components/settings-parts/settings-section'
import { useDeletedChats, useRestoreChat } from '@/app/(product)/_lib/shared/recently-deleted'
import type { SettingsSectionProps } from '@/app/(product)/o/[organizationId]/settings/_components/section-registry'

const TITLE = 'Deleted chats'

interface DeletedChatRowProps {
  organizationId: string
  chat: ReturnType<typeof useDeletedChats>['chats'][number]
}

function DeletedChatRow({ organizationId, chat }: DeletedChatRowProps) {
  const restore = useRestoreChat(organizationId)
  return (
    <SettingsRow label={chat.name} description={chat.deleted} leading={<Icon name='I073' />}>
      <Button size='sm' disabled={restore.pending} onClick={() => restore.run(chat.id)}>
        {restore.pending ? 'Restoring…' : 'Restore'}
      </Button>
    </SettingsRow>
  )
}

export default function RecentlyDeletedSection({ organization }: SettingsSectionProps) {
  const organizationId = organization.organization.id
  const deleted = useDeletedChats(organizationId)
  return (
    <>
      <SettingsPageHeader />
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
        ) : deleted.status === 'pending' ? (
          <SettingsSection title={TITLE} />
        ) : deleted.chats.length === 0 ? (
          <EmptyState title={deleted.hasAny ? 'No matching chats' : 'No deleted chats'} />
        ) : (
          <SettingsSection title={TITLE}>
            {deleted.chats.map((chat) => (
              <DeletedChatRow key={chat.id} organizationId={organizationId} chat={chat} />
            ))}
          </SettingsSection>
        )}
      </SectionStack>
    </>
  )
}
