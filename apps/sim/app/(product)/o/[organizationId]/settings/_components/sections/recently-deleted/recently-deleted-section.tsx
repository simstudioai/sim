'use client'

import { Tabs } from '@sim/emcn/tabs'
import { useQueryStates } from 'nuqs'
import { SettingsPageHeader } from '@/app/(product)/_components/settings-parts/settings-page'
import { SectionStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import {
  RECENTLY_DELETED_TABS,
  recentlyDeletedParsers,
  recentlyDeletedUrlKeys,
} from '@/app/(product)/_lib/data/recently-deleted'
import type { SettingsSectionProps } from '@/app/(product)/o/[organizationId]/settings/_components/section-registry'
import { DeletedChats } from '@/app/(product)/o/[organizationId]/settings/_components/sections/recently-deleted/deleted-chats'
import { DeletedWorkspaceItems } from '@/app/(product)/o/[organizationId]/settings/_components/sections/recently-deleted/deleted-workspace-items'

const TAB_LABEL: Record<(typeof RECENTLY_DELETED_TABS)[number], string> = {
  chat: 'Chats',
  all: 'All',
  table: 'Tables',
  file: 'Files',
  knowledge: 'Knowledge bases',
  workflow: 'Workflows',
  folder: 'Folders',
}

/**
 * Everything deleted that can still be restored: the organization's chats, then one workspace's
 * resources by kind, as the workspace's own Settings listed them.
 */
export default function RecentlyDeletedSection({ organization }: SettingsSectionProps) {
  const [{ tab }, setView] = useQueryStates(recentlyDeletedParsers, recentlyDeletedUrlKeys)
  const panel =
    tab === 'chat' ? (
      <DeletedChats organizationId={organization.organization.id} />
    ) : (
      <DeletedWorkspaceItems filter={tab} />
    )
  return (
    <SectionStack>
      <SettingsPageHeader />
      <Tabs
        label='Deleted item types'
        current={tab}
        onSelect={(next) => {
          const selected = RECENTLY_DELETED_TABS.find((candidate) => candidate === next)
          if (selected) void setView({ tab: selected })
        }}
        items={RECENTLY_DELETED_TABS.map((id) => ({
          id,
          label: TAB_LABEL[id],
          content: id === tab ? panel : null,
        }))}
      />
    </SectionStack>
  )
}
