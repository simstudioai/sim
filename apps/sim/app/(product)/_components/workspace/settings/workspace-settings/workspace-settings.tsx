'use client'

import { type ReactNode, useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { Icon } from '@sim/emcn/icon'
import { Section } from '@sim/emcn/section'
import { FailureNotice } from '@sim/emcn/status'
import { PageOverflow } from '@sim/emcn-platform/page-column'
import { notFound } from 'next/navigation'
import { workspacePath } from '@/lib/navigation/paths'
import { RequestAccessModal } from '@/app/(product)/_components/request-access-modal/request-access-modal'
import {
  DirectoryBack,
  DirectoryPage,
} from '@/app/(product)/_components/resource-directory/resource-directory'
import {
  SettingsBody,
  SettingsPageHeader,
} from '@/app/(product)/_components/settings-parts/settings-page'
import styles from '@/app/(product)/_components/workspace/settings/workspace-settings/workspace-settings.module.css'
import {
  LiveWorkspacePage,
  useEmbeddedWorkspacePage,
  useWorkspaceNavigation,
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
  const { push } = useWorkspaceNavigation()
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
              : 'Ask an admin for access.'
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
            push(hrefFor(getMyAccessRequestHref({ kind: 'workspace', workspaceId }, requestId)))
          }
          onClose={() => setRequesting(false)}
        />
      )}
    </>
  )
}

/**
 * The workspace's Settings tab on live data (docs/platform-brief.md L605–623): one page with every
 * section the viewer may open, each group a Section of activity rows that open the section's own
 * page, which leads with Back.
 */
export function LiveWorkspaceSettingsIndex({ workspaceId }: { workspaceId: string }) {
  const hrefFor = usePlatformHref()
  const settings = useWorkspaceSettings(workspaceId)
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
      <div className={styles.groups}>
        {settings.groups.map((group) => (
          <PageOverflow key={group.label}>
            <Section label={group.label} size='default' layout='columns' empty='No settings'>
              {group.items
                // Secrets moved to Connect (docs/platform-brief.md L615); Connect's Credentials
                // tab opens this section's page for the secrets it does not list itself.
                .filter((item) => item.key !== 'secrets')
                .map((item) => (
                  <ActivityRow
                    key={item.key}
                    href={hrefFor(workspacePath(workspaceId, `settings/${item.key}`))}
                    leading={<Icon name={item.icon} />}
                    title={item.title}
                    detail={item.description}
                  />
                ))}
            </Section>
          </PageOverflow>
        ))}
      </div>
    </LiveWorkspacePage>
  )
}

interface LiveWorkspaceSettingsProps {
  workspaceId: string
  section: WorkspaceSettingsKey
  children: ReactNode
}

/**
 * One Settings section's page: Back to the Settings tab, then the section in the same settings body
 * as organization Settings, under its own title. A section the viewer may not open answers as not
 * found. In a chat panel tab, whose own Back leads out, the section fills the tab instead.
 */
export function LiveWorkspaceSettings({
  workspaceId,
  section,
  children,
}: LiveWorkspaceSettingsProps) {
  const hrefFor = usePlatformHref()
  const embedded = useEmbeddedWorkspacePage()
  const settings = useWorkspaceSettings(workspaceId)
  const entry = settings.section(section)
  if (settings.status === 'ready' && !entry && !embedded) notFound()
  const back = hrefFor(workspacePath(workspaceId, 'settings'))
  const body = entry && (
    <SettingsBody
      title={entry.title}
      description={entry.description}
      headingLevel='h1'
      back={embedded ? undefined : back}
    >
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
  )
  if (embedded)
    return (
      <LiveWorkspacePage
        workspaceId={workspaceId}
        current='settings'
        read={
          settings.status === 'error'
            ? { status: 'error', message: 'Settings could not be loaded.', onRetry: settings.retry }
            : settings.status === 'pending'
              ? { status: 'pending' }
              : undefined
        }
      >
        {body || (
          <WorkspaceEmpty
            title='Section not found'
            description='You may not have access to this section.'
          />
        )}
      </LiveWorkspacePage>
    )
  return (
    <DirectoryPage>
      {(settings.status === 'error' || !body) && <DirectoryBack href={back} />}
      {settings.status === 'error' ? (
        <FailureNotice message='Settings could not be loaded.' onRetry={settings.retry} />
      ) : (
        body
      )}
    </DirectoryPage>
  )
}
