'use client'

import { useState } from 'react'
import {
  Chip,
  cn,
  overflowFadeSizeClass,
  Popover,
  PopoverContent,
  PopoverTrigger,
  scrollFadeAttributes,
  scrollFadeClass,
  Tooltip,
  useScrollEdges,
} from '@sim/emcn'
import { BookOpen } from '@sim/emcn/icons'
import { QUIET_TEXT_CLASS } from '@/components/ui/activity-status'
import { inter } from '@/app/_styles/fonts/inter/inter'
import { SourceCard } from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-card'
import type { SourceTagData } from '@/app/workspace/[workspaceId]/home/components/message-content/components/special-tags'

/** The action-row button, matching the copy and vote buttons beside it with room for a count. */
const BUTTON_CLASSES = `flex h-6 items-center gap-1 rounded-[6px] px-[5px] ${QUIET_TEXT_CLASS} text-caption leading-[18px] transition-colors hover-hover:bg-[var(--surface-hover)] focus-visible:outline-hidden data-[state=open]:bg-[var(--surface-active)] data-[state=open]:hover-hover:bg-[var(--surface-active)]`

interface MessageSourcesProps {
  sources: readonly SourceTagData[]
  onViewAll?: () => void
}

/**
 * The documents a reply cited, once each, behind one button in the reply's
 * action row: the prose already cites each claim inline, so the full list is
 * there for whoever wants it without a second block under the answer. Opens a
 * popover of one dense row per document.
 */
export function MessageSources({ sources, onViewAll }: MessageSourcesProps) {
  const [open, setOpen] = useState(false)
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const edges = useScrollEdges(scrollElement, { enabled: open })
  if (sources.length === 0) return null
  const label = `${sources.length} ${sources.length === 1 ? 'source' : 'sources'}`

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <PopoverTrigger asChild>
            <button type='button' aria-label={label} className={BUTTON_CLASSES}>
              <BookOpen className='size-[14px]' />
              <span>{sources.length}</span>
            </button>
          </PopoverTrigger>
        </Tooltip.Trigger>
        <Tooltip.Content side='top'>{label}</Tooltip.Content>
      </Tooltip.Root>
      <PopoverContent
        align='start'
        side='top'
        sideOffset={4}
        className={cn('w-[420px] p-0', inter.className)}
      >
        <div
          ref={setScrollElement}
          className={cn(
            'flex max-h-[320px] flex-col overflow-y-auto py-1',
            scrollFadeClass,
            overflowFadeSizeClass
          )}
          {...scrollFadeAttributes(edges)}
        >
          <div className='flex flex-col'>
            {sources.map((source) => (
              <SourceCard key={source.url} source={source} dense />
            ))}
          </div>
        </div>
        {onViewAll && (
          <div className='border-t border-[var(--border)] p-1'>
            <Chip
              leftIcon={BookOpen}
              onClick={() => {
                setOpen(false)
                onViewAll()
              }}
            >
              View all sources
            </Chip>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
