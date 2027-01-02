'use client'

import { type ReactNode, useId } from 'react'
import {
  cn,
  DisclosureChevron,
  Expandable,
  ExpandableContent,
  focusRingOutsetClass,
} from '@sim/emcn'
import { ActivityViewport } from '@/app/workspace/[workspaceId]/home/components/message-content/components/agent-group/activity-viewport'

export interface ActivityDisclosureProps {
  header: ReactNode
  children: ReactNode
  expanded: boolean
  onToggle: () => void
  isStreaming: boolean
  collapsible?: boolean
  unbounded?: boolean
}

/** Shared disclosure chrome; callers own expansion and blocking-interaction decisions. */
export function ActivityDisclosure({
  header,
  children,
  expanded,
  onToggle,
  isStreaming,
  unbounded = false,
  collapsible = true,
}: ActivityDisclosureProps) {
  const contentId = useId()
  const headerId = useId()

  return (
    <div className='flex min-w-0 flex-col'>
      {collapsible ? (
        <button
          type='button'
          aria-expanded={expanded}
          aria-controls={contentId}
          aria-labelledby={headerId}
          onClick={onToggle}
          className={cn(
            'group/agent flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-sm text-left',
            focusRingOutsetClass
          )}
        >
          <span id={headerId} className='flex min-w-0'>
            {header}
          </span>
          <DisclosureChevron
            expanded={expanded}
            className={cn(
              !expanded &&
                'opacity-0 group-hover/agent:opacity-100 group-focus-visible/agent:opacity-100 pointer-coarse:opacity-100'
            )}
          />
        </button>
      ) : (
        <div className='flex w-full min-w-0 items-center gap-2 text-left'>
          <span className='flex min-w-0'>{header}</span>
        </div>
      )}
      {collapsible && (
        <Expandable expanded={expanded}>
          <ExpandableContent id={contentId}>
            <div className='pt-2'>
              <ActivityViewport isStreaming={isStreaming} unbounded={unbounded}>
                {children}
              </ActivityViewport>
            </div>
          </ExpandableContent>
        </Expandable>
      )}
    </div>
  )
}
