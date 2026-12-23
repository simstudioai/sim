'use client'

import { type ComponentType, createContext, useContext } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { useClipboard } from '@sim/emcn/feedback/use-clipboard'
import { Icon } from '@sim/emcn/icon'
import { Menu, type MenuAction } from '@sim/emcn/menu'
import { toast } from '@/lib/toast/sink'
import type { LinkedSourceRow, SourceRowData } from '@/app/(product)/_lib/data/models/source-row'
import { useSourceLinkClick } from '@/app/(product)/_lib/data/source-links'

export interface SourceActionsProps {
  row: LinkedSourceRow
  actions: readonly MenuAction[]
  onLeave?: () => void
}

interface SourceActionsMenuProps {
  actions: readonly MenuAction[]
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

export function SourceActionsMenu({ actions, open, onOpenChange }: SourceActionsMenuProps) {
  return (
    <Menu
      label='Source actions'
      icon='I108'
      actions={actions}
      open={open}
      onOpenChange={onOpenChange}
    />
  )
}

function BaseSourceActions({ actions }: SourceActionsProps) {
  return <SourceActionsMenu actions={actions} />
}

const ActionsHost = createContext<ComponentType<SourceActionsProps> | null>(null)
/** Live sessions add the actions that need real data, such as a Sim link; fixtures add none. */
export const SourceActionsProvider = ActionsHost.Provider

interface SourceRowProps {
  row: SourceRowData
  onOpen?: (row: LinkedSourceRow) => void
  onSummarize?: (row: SourceRowData) => void
  /** Closes the surface holding the row before an action opens a dialog, which it would cover. */
  onLeave?: () => void
}

export function SourceRow({ row, onOpen, onSummarize, onLeave }: SourceRowProps) {
  const { copy } = useClipboard()
  const LinkActions = useContext(ActionsHost) ?? BaseSourceActions
  const { url } = row
  // An unavailable document, or one with no page to open, keeps the title without its link.
  const href = row.unavailable ? undefined : url
  const follow = useSourceLinkClick({
    url: href,
    title: row.title,
    connectorType: row.connectorType,
  })
  const summarize: MenuAction[] = onSummarize
    ? [
        {
          id: 'summarize',
          label: 'Summarize',
          icon: 'sparkles',
          onSelect: () => onSummarize(row),
        },
      ]
    : []
  const actions = row.unavailable ? null : url ? (
    <LinkActions
      row={{ ...row, url }}
      onLeave={onLeave}
      actions={[
        ...summarize,
        {
          id: 'copy',
          label: 'Copy link',
          icon: 'I006',
          onSelect: () =>
            void copy(url).then((copied) => {
              if (!copied) toast.error('Failed to copy link')
            }),
        },
      ]}
    />
  ) : (
    summarize.length > 0 && <SourceActionsMenu actions={summarize} />
  )
  const detail = [row.meta, row.snippet].filter(Boolean).join(' · ') || undefined
  // A result is a link row with its "…" on the right, as a search's results are (L313, Emir's
  // direction for Search); an unavailable one keeps its title without a link.
  if (!href)
    return (
      <ActivityRow
        readOnly
        leading={<Icon name='I041' />}
        title={row.title}
        detail={detail}
        actions={actions || undefined}
      />
    )
  return (
    <ActivityRow
      leading={<Icon name='I041' />}
      title={row.title}
      detail={detail}
      options={actions || undefined}
      href={href}
      onFollow={(event) => {
        onOpen?.({ ...row, url: href })
        follow?.(event)
      }}
    />
  )
}
