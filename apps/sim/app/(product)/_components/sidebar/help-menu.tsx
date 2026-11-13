'use client'

import { ActionMenu, type MenuAction } from '@sim/emcn/menu/action-menu'
import { SESSION_HELP } from '@/app/(product)/_components/session/shell-actions'
import type { ShellHelp } from '@/app/(product)/_lib/data/models/shell'
import { openLinkInNewTab } from '@/app/(product)/_lib/shared/row-links'

interface HelpMenuProps {
  help?: ShellHelp
}

/** The `?` at the foot of the sidebar: a desktop update when one is waiting, the desktop app and the docs (L205–209). */
export function HelpMenu({ help = SESSION_HELP }: HelpMenuProps) {
  const { desktopUpdate, downloadUrl } = help
  const actions: MenuAction[] = [
    ...(desktopUpdate
      ? [
          {
            id: 'desktop-update',
            label: desktopUpdate.label,
            icon: 'I049',
            disabled: desktopUpdate.disabled,
            onSelect: desktopUpdate.run,
          } satisfies MenuAction,
        ]
      : []),
    ...(downloadUrl
      ? [
          {
            id: 'downloads',
            label: 'Download apps',
            icon: 'I102',
            children: [
              {
                id: 'macos',
                label: 'Sim for macOS',
                icon: 'I113',
                accent: true,
                trailingIcon: 'I030',
                onSelect: () => openLinkInNewTab(downloadUrl),
              },
            ],
          } satisfies MenuAction,
        ]
      : []),
    {
      id: 'documentation',
      label: 'Documentation',
      icon: 'I082',
      trailingIcon: 'I030',
      onSelect: () => {
        help.onDocumentationOpened?.()
        openLinkInNewTab(help.documentationUrl)
      },
    },
  ]
  return <ActionMenu label='Help' triggerSize='default' icon='I047' actions={actions} />
}
