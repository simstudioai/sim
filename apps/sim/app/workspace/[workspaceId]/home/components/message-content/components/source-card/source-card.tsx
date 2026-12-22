'use client'

import { type MouseEvent, type ReactNode, useState } from 'react'
import {
  chipGeometryClass,
  chipHoverSurfaceClass,
  chipIconSlotClass,
  chipRadiusClass,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  OverflowText,
  toast,
  useCopyToClipboard,
} from '@sim/emcn'
import { Link as LinkIcon, Sparkles } from '@sim/emcn/icons'
import { formatDate } from '@sim/utils/formatting'
import { getContextMenuPosition } from '@/lib/core/utils/context-menu'
import { findTermMatches, queryTerms } from '@/lib/knowledge/search/snippet'
import {
  useOpenSimLinkForm,
  useSimLinkOrganizationId,
} from '@/app/o/[organizationId]/links/sim-link-organization-provider'
import { SimLinkMenuItem } from '@/app/o/[organizationId]/links/sim-link-shortcut'
import {
  SourceIcon,
  sourceLabel,
  sourceSiteName,
} from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-chip'
import { useSourceNavigation } from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-history-context'
import type { SourceTagData } from '@/app/workspace/[workspaceId]/home/components/message-content/components/special-tags'

const SOURCE_ROW_CLASSES = cn(
  'not-prose flex items-start gap-2 px-2 py-2 transition-colors focus-within:bg-[var(--surface-hover)]',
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

type ContextMenuPosition = ReturnType<typeof getContextMenuPosition>

interface SourceContextMenuProps {
  source: SourceTagData
  position: ContextMenuPosition
  onClose: () => void
  onSummarize?: (source: SourceTagData) => void
}

/** A source's actions, anchored where its row was right-clicked or its context-menu key pressed. */
function SourceContextMenu({ source, position, onClose, onSummarize }: SourceContextMenuProps) {
  const { copy } = useCopyToClipboard()
  const simLinkOrganizationId = useSimLinkOrganizationId()
  const openSimLinkForm = useOpenSimLinkForm()
  return (
    <DropdownMenu open onOpenChange={(open) => !open && onClose()} modal={false}>
      <DropdownMenuTrigger asChild>
        <div
          aria-hidden
          tabIndex={-1}
          className='pointer-events-none fixed size-px'
          style={{ left: `${position.x}px`, top: `${position.y}px` }}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align='start'
        side='bottom'
        sideOffset={4}
        aria-label={`Actions for ${sourceLabel(source)}`}
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        {onSummarize && (
          <DropdownMenuItem onSelect={() => onSummarize(source)}>
            <Sparkles />
            Summarize
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          onSelect={async () => {
            if (await copy(source.url)) toast.success('Link copied')
            else toast.error('Failed to copy link')
          }}
        >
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
      </DropdownMenuContent>
    </DropdownMenu>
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

/**
 * Source results share the same document identity and actions across search and cited evidence.
 * The row is the link; its actions open from the context menu, so no row carries a trailing ⋯.
 */
export function SourceCard({ source, query, onSummarize, dense = false }: SourceCardProps) {
  const navigate = useSourceNavigation(source)
  const [menuAt, setMenuAt] = useState<ContextMenuPosition | null>(null)
  const openMenu = (event: MouseEvent<HTMLDivElement>) => {
    event.preventDefault()
    setMenuAt(getContextMenuPosition(event))
  }
  const menu = menuAt && (
    <SourceContextMenu
      source={source}
      position={menuAt}
      onClose={() => setMenuAt(null)}
      onSummarize={onSummarize}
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
      <div className='not-prose py-1'>
        <div
          onContextMenu={openMenu}
          className={cn(
            chipGeometryClass,
            chipHoverSurfaceClass,
            'flex transition-colors focus-within:bg-[var(--surface-hover)]'
          )}
        >
          <span className={chipIconSlotClass}>
            <SourceIcon source={source} />
          </span>
          <a
            href={source.url}
            target='_blank'
            rel='noopener noreferrer'
            data-source-link=''
            onClick={navigate}
            onAuxClick={navigate}
            className='min-w-0 flex-1 text-sm text-[var(--text-primary)] no-underline focus-visible:rounded-sm focus-visible:outline focus-visible:outline-[var(--text-icon)]'
          >
            <OverflowText
              label={source.title?.trim() || sourceLabel(source)}
              focusTarget='nearest-interactive'
            />
          </a>
          <OverflowText
            label={meta.join(' · ')}
            className='max-w-[40%] shrink-0 text-caption leading-[18px] text-[var(--text-muted)]'
          />
        </div>
        {menu}
      </div>
    )
  }

  return (
    <div className={SOURCE_ROW_CLASSES} onContextMenu={openMenu}>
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
            className='min-w-0 flex-1 text-sm [overflow-wrap:anywhere] text-[var(--text-primary)] no-underline focus-visible:rounded-sm focus-visible:outline focus-visible:outline-[var(--text-icon)]'
          >
            {sourceLabel(source)}
          </a>
        </div>
        <div className='flex min-w-0 flex-col gap-1 pl-6'>
          <OverflowText
            label={meta.join(' · ')}
            className='text-caption leading-[18px] text-[var(--text-muted)]'
          />
          {source.snippet && (
            <p className='line-clamp-3 text-sm [overflow-wrap:anywhere] text-[var(--text-primary)]'>
              {highlightTerms(source.snippet, query)}
            </p>
          )}
        </div>
      </div>
      {menu}
    </div>
  )
}
