'use client'

import { type ReactNode, useState } from 'react'
import {
  chipHoverSurfaceClass,
  chipIconSlotClass,
  chipRadiusClass,
  cn,
  focusRingOutsetClass,
  type MenuActions,
  OverflowText,
  PositionedMenu,
  RowActionsMenu,
} from '@sim/emcn'
import { Sparkles } from '@sim/emcn/icons'
import { formatDate } from '@sim/utils/formatting'
import { findTermMatches, queryTerms } from '@/lib/knowledge/search/snippet'
import { useSimLinkMenuAction } from '@/app/o/[organizationId]/links/sim-link-shortcut'
import {
  copyLinkAction,
  copyWithToast,
  openInNewTabAction,
} from '@/app/workspace/[workspaceId]/components/row-actions'
import {
  SourceIcon,
  sourceLabel,
  sourceSiteName,
} from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-chip'
import {
  useRecordSourceOpen,
  useSourceNavigation,
} from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-history-context'
import type { SourceTagData } from '@/app/workspace/[workspaceId]/home/components/message-content/components/special-tags'
import { useContextMenu } from '@/hooks/use-context-menu'

const SOURCE_ROW_CLASSES = cn(
  'group/source flex items-start gap-2 px-2 py-2 transition-colors focus-within:bg-[var(--surface-hover)]',
  chipHoverSurfaceClass,
  chipRadiusClass
)
const SOURCE_ROW_MARK_CLASSES = cn(chipIconSlotClass, 'mt-0.5')

/**
 * The snippet with every query term in bold, so the reader sees why the
 * document matched. Terms are matched as whole words in any script,
 * case-insensitively, by the same rule the snippet was centred with.
 */
function highlightTerms(text: string, query: string | undefined): ReactNode {
  const matches = findTermMatches(text, queryTerms(query))
  if (matches.length === 0) return text
  const parts: ReactNode[] = []
  let cursor = 0
  for (const match of matches) {
    if (match.index > cursor) parts.push(text.slice(cursor, match.index))
    parts.push(
      <strong key={match.index} className='font-medium text-[var(--text-primary)]'>
        {text.slice(match.index, match.index + match.length)}
      </strong>
    )
    cursor = match.index + match.length
  }
  if (cursor < text.length) parts.push(text.slice(cursor))
  return parts
}

function parseUpdatedAt(value: string | undefined): Date | null {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

interface SourceCardProps {
  source: SourceTagData
  /** The query the document was found for; its terms are bolded in the snippet. */
  query?: string
  /** Offers a Summarize action that asks the agent about this document. */
  onSummarize?: (source: SourceTagData) => void
}

/** Source results share the same document identity and actions across search and cited evidence. */
export function SourceCard({ source, query, onSummarize }: SourceCardProps) {
  const navigate = useSourceNavigation(source)
  const recordSourceOpen = useRecordSourceOpen()
  const menu = useContextMenu()
  const [moreOpen, setMoreOpen] = useState(false)
  const simLinkAction = useSimLinkMenuAction(
    source.url,
    sourceLabel(source),
    moreOpen || menu.isOpen
  )
  const actions: MenuActions = [
    openInNewTabAction(() => {
      recordSourceOpen(source)
      window.open(source.url, '_blank', 'noopener,noreferrer')
    }),
    copyLinkAction(() => void copyWithToast(source.url, 'link')),
    simLinkAction,
    onSummarize && {
      id: 'summarize',
      label: 'Summarize',
      icon: Sparkles,
      onSelect: () => onSummarize(source),
    },
  ]
  const menuTriggers = {
    onContextMenu: menu.handleContextMenu,
    onKeyDown: menu.handleContextMenuKey,
  }
  // Shown on hover and focus, and always on touch, where neither reaches it.
  const moreButton = (
    <span className='shrink-0 opacity-0 group-focus-within/source:opacity-100 group-hover/source:opacity-100 has-aria-expanded:opacity-100 pointer-coarse:opacity-100'>
      <RowActionsMenu
        label={`Actions for ${sourceLabel(source)}`}
        actions={actions}
        onOpenChange={setMoreOpen}
      />
    </span>
  )
  const sourceMenu = menu.isOpen && (
    <PositionedMenu
      open={menu.isOpen}
      position={menu.position}
      onClose={menu.closeMenu}
      actions={actions}
    />
  )
  const updatedAt = parseUpdatedAt(source.updatedAt)
  const meta = [
    sourceSiteName(source),
    source.author?.trim() || null,
    updatedAt ? formatDate(updatedAt) : null,
  ].filter((part): part is string => Boolean(part))

  return (
    <div {...menuTriggers} className={SOURCE_ROW_CLASSES}>
      <div className='flex min-w-0 flex-1 flex-col gap-1'>
        <div className='flex items-start gap-2'>
          <span className={SOURCE_ROW_MARK_CLASSES}>
            <SourceIcon source={source} />
          </span>
          <a
            href={source.url}
            target='_blank'
            rel='noopener noreferrer'
            data-source-link=''
            onClick={navigate}
            onAuxClick={navigate}
            className={cn(
              'min-w-0 flex-1 rounded-sm text-sm [overflow-wrap:anywhere] text-[var(--text-primary)] no-underline',
              focusRingOutsetClass
            )}
          >
            {sourceLabel(source)}
          </a>
        </div>
        <div className='flex min-w-0 flex-col gap-1 pl-6'>
          <OverflowText
            label={meta.join(' · ')}
            className='text-caption leading-4.5 text-[var(--text-muted)]'
          />
          {source.snippet && (
            <p className='line-clamp-3 text-sm [overflow-wrap:anywhere] text-[var(--text-primary)]'>
              {highlightTerms(source.snippet, query)}
            </p>
          )}
        </div>
      </div>
      {moreButton}
      {sourceMenu}
    </div>
  )
}
