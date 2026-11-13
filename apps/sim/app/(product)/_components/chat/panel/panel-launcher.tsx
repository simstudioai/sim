'use client'

import { type ReactNode, useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { Button } from '@sim/emcn/button'
import { Icon, type IconName } from '@sim/emcn/icon'
import { PageColumn, PageOverflow } from '@sim/emcn-platform/page-column'
import { workspacePath } from '@/lib/navigation/paths'
import styles from '@/app/(product)/_components/chat/panel/panels.module.css'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'

export type WorkspacePage = 'workflows' | 'tables' | 'files' | 'logs' | 'settings'

/** A workspace's pages, in the order the panel lists them (docs/platform-brief.md L553). */
const WORKSPACE_PAGES: readonly { page: WorkspacePage; title: string; icon: IconName }[] = [
  { page: 'workflows', title: 'Workflows', icon: 'I118' },
  { page: 'tables', title: 'Tables', icon: 'I033' },
  { page: 'files', title: 'Files', icon: 'I015' },
  { page: 'logs', title: 'Logs', icon: 'I075' },
  { page: 'settings', title: 'Settings', icon: 'I116' },
]

/** Something a workspace page lists, which opens in the tab. */
export interface LauncherItem {
  id: string
  name: string
  icon: IconName
  providerId?: string
}

type Level =
  | { kind: 'start' }
  | { kind: 'workspaces' }
  | { kind: 'workspace'; id: string }
  | { kind: 'page'; id: string; page: WorkspacePage }

interface PanelLauncherProps {
  /** The same Recents Home lists, under the bar. */
  recents?: ReactNode
  workspaces: readonly { id: string; name: string }[]
  /** Opens a terminal, on desktop only; without it the launcher starts at the workspace list. */
  onTerminal?: () => void
  /** What a workspace page lists inside the tab; null opens the page itself. */
  pageItems?: (workspaceId: string, page: WorkspacePage) => readonly LauncherItem[] | null
  onItem?: (item: LauncherItem) => void
}

/** A level's activity rows, whose hover surfaces reach past the text edge. */
function Rows({ label, children }: { label: string; children: ReactNode }) {
  return (
    <PageOverflow>
      <ul className={styles.rows} aria-label={label}>
        {children}
      </ul>
    </PageOverflow>
  )
}

function Back({ onBack }: { onBack: () => void }) {
  return (
    <PageOverflow>
      <div className={styles.back}>
        <Button iconLeft='I093' onClick={onBack}>
          Back
        </Button>
      </div>
    </PageOverflow>
  )
}

/**
 * A new tab (docs/platform-brief.md L547–559): Recents on top, under the browser bar on desktop, and in the
 * center the only way to open the panel's modules, as activity rows. Desktop offers Terminal and
 * Workspaces; the web goes straight to the workspace list. A workspace lists its pages, each with a
 * Back above it.
 */
export function PanelLauncher({
  recents,
  workspaces,
  onTerminal,
  pageItems,
  onItem,
}: PanelLauncherProps) {
  const hrefFor = usePlatformHref()
  const [level, setLevel] = useState<Level>(onTerminal ? { kind: 'start' } : { kind: 'workspaces' })
  const workspace = 'id' in level ? workspaces.find((item) => item.id === level.id) : undefined
  function center(): ReactNode {
    if (level.kind === 'start')
      return (
        <Rows label='Panel destinations'>
          <ActivityRow
            leading={<Icon name='I107' />}
            title='Terminal'
            detail='Run commands in this session'
            onOpen={() => onTerminal?.()}
          />
          <ActivityRow
            title='Workspaces'
            detail='Open a workspace'
            onOpen={() => setLevel({ kind: 'workspaces' })}
          />
        </Rows>
      )
    if (level.kind === 'workspaces')
      return (
        <>
          {onTerminal && <Back onBack={() => setLevel({ kind: 'start' })} />}
          <Rows label='Workspaces'>
            {workspaces.map((item) => (
              <ActivityRow
                key={item.id}
                title={item.name}
                onOpen={() => setLevel({ kind: 'workspace', id: item.id })}
              />
            ))}
          </Rows>
        </>
      )
    if (level.kind === 'workspace')
      return (
        <>
          <Back onBack={() => setLevel({ kind: 'workspaces' })} />
          <Rows label={workspace?.name ?? 'Workspace'}>
            {WORKSPACE_PAGES.map(({ page, title, icon }) =>
              page !== 'settings' && pageItems?.(level.id, page) ? (
                <ActivityRow
                  key={page}
                  leading={<Icon name={icon} />}
                  title={title}
                  onOpen={() => setLevel({ kind: 'page', id: level.id, page })}
                />
              ) : (
                <ActivityRow
                  key={page}
                  leading={<Icon name={icon} />}
                  title={title}
                  href={hrefFor(workspacePath(level.id, page))}
                />
              )
            )}
          </Rows>
        </>
      )
    const items = pageItems?.(level.id, level.page) ?? []
    const title = WORKSPACE_PAGES.find((row) => row.page === level.page)?.title ?? level.page
    return (
      <>
        <Back onBack={() => setLevel({ kind: 'workspace', id: level.id })} />
        <Rows label={title}>
          {items.map((item) => (
            <ActivityRow
              key={item.id}
              leading={
                item.providerId ? <Icon providerId={item.providerId} /> : <Icon name={item.icon} />
              }
              title={item.name}
              onOpen={() => onItem?.(item)}
            />
          ))}
        </Rows>
      </>
    )
  }
  return (
    <div className={styles.start}>
      <PageColumn>
        <div className={styles.startBody}>
          {recents && <PageOverflow>{recents}</PageOverflow>}
          <div className={styles.center}>{center()}</div>
        </div>
      </PageColumn>
    </div>
  )
}
