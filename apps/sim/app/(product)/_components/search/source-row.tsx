'use client'

import {
  type ComponentType,
  createContext,
  type MouseEvent,
  type ReactNode,
  useContext,
} from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { useClipboard } from '@sim/emcn/feedback/use-clipboard'
import { Icon } from '@sim/emcn/icon'
import { ActionMenu, type MenuAction } from '@sim/emcn/menu/action-menu'
import { toast } from '@/lib/toast/sink'
import { onExternalLinkClick } from '@/app/(product)/_lib/data/external-link'
import type { LinkedSourceRow, SourceRowData } from '@/app/(product)/_lib/data/models/source-row'

export interface SourceActionsProps {
  row: LinkedSourceRow
  actions: readonly MenuAction[]
  onLeave?: () => void
}

interface SourceActionsMenuProps {
  row: SourceRowData
  actions: readonly MenuAction[]
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

export function SourceActionsMenu({ row, actions, open, onOpenChange }: SourceActionsMenuProps) {
  return (
    <ActionMenu
      label={`Actions for ${row.title}`}
      icon='I108'
      triggerSize='default'
      actions={actions}
      open={open}
      onOpenChange={onOpenChange}
    />
  )
}

function BaseSourceActions({ row, actions }: SourceActionsProps) {
  return <SourceActionsMenu row={row} actions={actions} />
}

const ActionsHost = createContext<ComponentType<SourceActionsProps> | null>(null)
/** Live sessions add the actions that need real data, such as a Sim link; fixtures add none. */
export const SourceActionsProvider = ActionsHost.Provider

interface SourceLinkProps {
  href: string
  onClick: (event: MouseEvent<HTMLAnchorElement>) => void
  /** The row's class, density and content, which ActivityRow renders through this link. */
  className?: string
  'data-density'?: string
  children?: ReactNode
}

/** A result's own link, opening its page in a new tab; ActivityRow supplies its look and content. */
function SourceLink({
  href,
  onClick,
  className,
  'data-density': density,
  children,
}: SourceLinkProps) {
  return (
    <a
      className={className}
      data-density={density}
      data-source-link=''
      href={href}
      target='_blank'
      rel='noopener noreferrer'
      onClick={onClick}
    >
      {children}
    </a>
  )
}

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
  const summarize: MenuAction[] = onSummarize
    ? [{ id: 'summarize', label: 'Summarize', onSelect: () => onSummarize(row) }]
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
          onSelect: () =>
            void copy(url).then((copied) => {
              if (!copied) toast.error('Unable to copy link')
            }),
        },
      ]}
    />
  ) : (
    summarize.length > 0 && <SourceActionsMenu row={row} actions={summarize} />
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
      render={
        <SourceLink
          href={href}
          onClick={(event) => {
            onOpen?.({ ...row, url: href })
            onExternalLinkClick(event, href)
          }}
        />
      }
    />
  )
}
