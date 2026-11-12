'use client'

import { type ReactNode, useState } from 'react'
import { PageOverflow } from '@sim/emcn-platform/page-column'
import { notFound, useRouter } from 'next/navigation'
import { workspacePath } from '@/lib/navigation/paths'
import { RequestAccessModal } from '@/app/(product)/_components/request-access-modal/request-access-modal'
import { SettingsNavigation } from '@/app/(product)/_components/settings-navigation/settings-navigation'
import {
  SettingsBody,
  SettingsPageHeader,
} from '@/app/(product)/_components/settings-parts/settings-page'
import {
  LiveWorkspacePage,
  WorkspaceEmpty,
  WorkspacePage,
} from '@/app/(product)/_components/workspace/workspace-page/workspace-page'
import type { WorkspaceSummary } from '@/app/(product)/_components/workspace/workspace-session/model'
import { getMyAccessRequestHref } from '@/app/(product)/_lib/data/requests'
import {
  useWorkspaceSettings,
  type WorkspaceSettingsKey,
} from '@/app/(product)/_lib/data/workspace-settings'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import styles from '@/app/(product)/workspace/[workspaceId]/settings/_components/workspace-settings/workspace-settings.module.css'

/** Example workspaces have no settings to show: the tab is in place and empty. */
export function WorkspaceSettings({ workspace }: { workspace: WorkspaceSummary }) {
  return <WorkspacePage workspace={workspace} current='settings' />
}

interface RestrictedSectionProps {
  workspaceId: string
  restriction: ReturnType<ReturnType<typeof useWorkspaceSettings>['restriction']>
}

/** A section the viewer's permission group withholds, offering the request they may make for it. */
function RestrictedSection({ workspaceId, restriction }: RestrictedSectionProps) {
  const router = useRouter()
  const hrefFor = usePlatformHref()
  const [requesting, setRequesting] = useState(false)
  const { entry, accepting } = restriction
  const requestable = accepting && entry?.state === 'requestable'
  return (
    <>
      <WorkspaceEmpty
        title='Access required'
        description={
          requestable
            ? entry.pendingRequestId
              ? 'Your request is pending.'
              : 'Ask an administrator for access.'
            : entry?.state === 'requestable'
              ? 'Access requests are paused for your organization.'
              : 'Your organization restricts this feature.'
        }
        action={
          requestable
            ? {
                label: entry.pendingRequestId ? 'View request' : 'Request access',
                onClick: () => setRequesting(true),
              }
            : undefined
        }
      />
      {requesting && entry && (
        <RequestAccessModal
          scope={{ kind: 'workspace', workspaceId }}
          target={entry.target}
          label={entry.label}
          onViewRequest={(requestId) =>
            router.push(
              hrefFor(getMyAccessRequestHref({ kind: 'workspace', workspaceId }, requestId))
            )
          }
          onClose={() => setRequesting(false)}
        />
      )}
    </>
  )
}

interface LiveWorkspaceSettingsProps {
  workspaceId: string
  section: WorkspaceSettingsKey
  children: ReactNode
}

/**
 * The workspace's Settings tab on live data: its sections in the organization Settings navigation's
 * pattern beside the open section, which renders in the same settings body as organization
 * Settings. The workspace's name is the tab's `h1`, so the section's header is an `h2`. A section
 * the viewer may not open answers as not found.
 */
export function LiveWorkspaceSettings({
  workspaceId,
  section,
  children,
}: LiveWorkspaceSettingsProps) {
  const hrefFor = usePlatformHref()
  const settings = useWorkspaceSettings(workspaceId)
  const entry = settings.section(section)
  if (settings.status === 'ready' && !entry) notFound()
  const groups = settings.groups.map((group) => ({
    label: group.label,
    items: group.items.map((item) => ({
      key: item.key,
      title: item.title,
      icon: item.icon,
      href: hrefFor(workspacePath(workspaceId, `settings/${item.key}`)),
    })),
  }))
  return (
    <LiveWorkspacePage
      workspaceId={workspaceId}
      current='settings'
      read={
        settings.status === 'error'
          ? {
              status: 'error',
              message: 'Settings could not be loaded.',
              onRetry: settings.retry,
            }
          : settings.status === 'pending'
            ? { status: 'pending' }
            : undefined
      }
    >
      {entry && (
        <div className={styles.layout}>
          <div className={styles.navigation}>
            <PageOverflow>
              <SettingsNavigation section={section} groups={groups} />
            </PageOverflow>
          </div>
          <SettingsBody title={entry.title} description={entry.description} headingLevel='h2'>
            {entry.restrictedBy ? (
              <>
                <SettingsPageHeader />
                <RestrictedSection
                  workspaceId={workspaceId}
                  restriction={settings.restriction(entry.restrictedBy)}
                />
              </>
            ) : (
              children
            )}
          </SettingsBody>
        </div>
      )}
    </LiveWorkspacePage>
  )
}
