'use client'

import { type ReactNode, type RefObject, useRef } from 'react'
import {
  Button,
  chipGeometryClass,
  chipHoverSurfaceClass,
  chipIconSlotClass,
  chipRadiusClass,
  cn,
  DropdownMenuItem,
  focusRingOutsetClass,
  OverflowText,
  PositionedMenu,
} from '@sim/emcn'
import { ArrowUpRight, Link as LinkIcon, MoreHorizontal, Sparkles } from '@sim/emcn/icons'
import { formatDate } from '@sim/utils/formatting'
import { findTermMatches, queryTerms } from '@/lib/knowledge/search/snippet'
import {
  useOpenSimLinkForm,
  useSimLinkOrganizationId,
} from '@/app/o/[organizationId]/links/sim-link-organization-provider'
import { SimLinkMenuItem } from '@/app/o/[organizationId]/links/sim-link-shortcut'
import { copyWithToast } from '@/app/workspace/[workspaceId]/components/row-actions'
import {
  SourceIcon,
  sourceLabel,
  sourceSiteName,
} from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-chip'
import { useSourceNavigation } from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-history-context'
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

interface SourceMenuProps {
  source: SourceTagData
  onSummarize?: (source: SourceTagData) => void
  position: { x: number; y: number }
  onClose: () => void
  /** Where focus goes back to when the menu closes with nowhere else to land. */
  returnFocusTo: RefObject<HTMLAnchorElement | null>
}

/**
 * The row's verbs, opened by its ⋯ button, a right-click, the context-menu key or Shift+F10 on
 * the row.
 */
function SourceMenu({ source, onSummarize, position, onClose, returnFocusTo }: SourceMenuProps) {
  const simLinkOrganizationId = useSimLinkOrganizationId()
  const openSimLinkForm = useOpenSimLinkForm()
  return (
    <PositionedMenu
      open
      position={position}
      onClose={onClose}
      onCloseAutoFocus={(event) => {
        event.preventDefault()
        if (document.activeElement === document.body) returnFocusTo.current?.focus()
      }}
    >
      <DropdownMenuItem onSelect={() => window.open(source.url, '_blank', 'noopener,noreferrer')}>
        <ArrowUpRight />
        Open in new tab
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => void copyWithToast(source.url, 'link')}>
        <LinkIcon />
        Copy link
      </DropdownMenuItem>
      {simLinkOrganizationId && (
        <SimLinkMenuItem
          organizationId={simLinkOrganizationId}
          url={source.url}
          onCreate={() => openSimLinkForm(source.url, sourceLabel(source))}
        />
      )}
      {onSummarize && (
        <DropdownMenuItem onSelect={() => onSummarize(source)}>
          <Sparkles />
          Summarize
        </DropdownMenuItem>
      )}
    </PositionedMenu>
  )
}

interface SourceCardProps {
  source: SourceTagData
  /** The query the document was found for; its terms are bolded in the snippet. */
  query?: string
  /** Offers a Summarize action that asks the agent about this document. */
  onSummarize?: (source: SourceTagData) => void
  /**
   * One line per document: the mark, the title, and where it lives, with no
   * snippet. For a list under a reply whose prose already cites each claim.
   */
  dense?: boolean
}

/** Source results share the same document identity and actions across search and cited evidence. */
export function SourceCard({ source, query, onSummarize, dense = false }: SourceCardProps) {
  const navigate = useSourceNavigation(source)
  const menu = useContextMenu()
  const linkRef = useRef<HTMLAnchorElement>(null)
  // The menu closes on the press outside it, so a press on ⋯ while it is open must not reopen it.
  const openAtPress = useRef(false)
  const menuTriggers = {
    onContextMenu: menu.handleContextMenu,
    onKeyDown: menu.handleContextMenuKey,
  }
  // Shown on hover and focus, and always on touch, where neither reaches it.
  const moreButton = (
    <Button
      variant='quiet'
      size='icon-sm'
      aria-label={`Actions for ${sourceLabel(source)}`}
      aria-haspopup='menu'
      aria-expanded={menu.isOpen}
      onPointerDown={() => {
        openAtPress.current = menu.isOpen
      }}
      onClick={(event) => {
        if (openAtPress.current || menu.isOpen) {
          openAtPress.current = false
          menu.closeMenu()
          return
        }
        const bounds = event.currentTarget.getBoundingClientRect()
        menu.openMenuAt({ x: bounds.left, y: bounds.bottom })
      }}
      className='shrink-0 opacity-0 group-focus-within/source:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 pointer-coarse:opacity-100 hover-hover:group-hover/source:opacity-100'
    >
      <MoreHorizontal aria-hidden className='size-4' />
    </Button>
  )
  const sourceMenu = menu.isOpen && (
    <SourceMenu
      source={source}
      onSummarize={onSummarize}
      position={menu.position}
      onClose={menu.closeMenu}
      returnFocusTo={linkRef}
    />
  )
  const updatedAt = parseUpdatedAt(source.updatedAt)
  const meta = [
    sourceSiteName(source),
    source.author?.trim() || null,
    updatedAt ? formatDate(updatedAt) : null,
  ].filter((part): part is string => Boolean(part))

  if (dense) {
    return (
      <div className='py-1'>
        <div
          {...menuTriggers}
          className={cn(
            chipGeometryClass,
            chipHoverSurfaceClass,
            'group/source flex transition-colors focus-within:bg-[var(--surface-hover)]'
          )}
        >
          <span className={chipIconSlotClass}>
            <SourceIcon source={source} />
          </span>
          <a
            ref={linkRef}
            href={source.url}
            target='_blank'
            rel='noopener noreferrer'
            data-source-link=''
            onClick={navigate}
            onAuxClick={navigate}
            className={cn(
              'min-w-0 flex-1 rounded-sm text-sm text-[var(--text-primary)] no-underline',
              focusRingOutsetClass
            )}
          >
            <OverflowText
              label={source.title?.trim() || sourceLabel(source)}
              focusTarget='nearest-interactive'
            />
          </a>
          <OverflowText
            label={meta.join(' · ')}
            className='max-w-[40%] shrink-0 text-caption leading-4.5 text-[var(--text-muted)]'
          />
          {moreButton}
        </div>
        {sourceMenu}
      </div>
    )
  }

  return (
    <div {...menuTriggers} className={SOURCE_ROW_CLASSES}>
      <div className='flex min-w-0 flex-1 flex-col gap-1'>
        <div className='flex items-start gap-2'>
          <span className={SOURCE_ROW_MARK_CLASSES}>
            <SourceIcon source={source} />
          </span>
          <a
            ref={linkRef}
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
