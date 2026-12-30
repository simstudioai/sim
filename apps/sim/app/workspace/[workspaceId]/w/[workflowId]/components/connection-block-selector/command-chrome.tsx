'use client'

import { type ComponentPropsWithoutRef, forwardRef, memo, useCallback, useRef } from 'react'
import { cn, scrollFadeAttributes, scrollFadeClass, useScrollEdges } from '@sim/emcn'
import { Search } from '@sim/emcn/icons'
import { Command } from 'cmdk'
import { MemoizedCommandItem } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/search-modal/components/command-items'
import type { SearchBlockItem } from '@/stores/modals/search/types'

type CommandInputProps = ComponentPropsWithoutRef<typeof Command.Input>
type CommandListProps = ComponentPropsWithoutRef<typeof Command.List>

type CommandSearchProps = Omit<CommandInputProps, 'className'>

/** The fog repaints the selector card's own `--surface-2`, or it reads as a tinted band under the input. */
const SEARCH_FOG_CLASSNAME =
  'bg-[linear-gradient(to_bottom,var(--surface-2)_0%,color-mix(in_srgb,var(--surface-2)_88%,transparent)_68%,transparent_100%)]'

/** The canvas block selector's group label, sized for its narrow card: an 18px label 8px above its rows. */
export const CANVAS_GROUP_HEADING_CLASSNAME =
  '[&_[cmdk-group-heading]]:mb-2 [&_[cmdk-group-heading]]:flex [&_[cmdk-group-heading]]:h-4.5 [&_[cmdk-group-heading]]:items-center [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:text-caption [&_[cmdk-group-heading]]:text-[var(--text-muted)]'

/**
 * The canvas block selector's borderless search field, layered over its fading result list.
 *
 * The matching indent and negative margin give leading glyphs room inside
 * Chrome's input clip edge without moving the text out of alignment.
 */
export const CommandSearch = forwardRef<HTMLInputElement, CommandSearchProps>(
  function CommandSearch(props, ref) {
    return (
      <div
        className={cn(
          'nodrag nopan absolute inset-x-[3px] top-[3px] z-20 flex h-12 cursor-text items-center gap-2 rounded-t-card px-2.5 pb-2',
          SEARCH_FOG_CLASSNAME
        )}
      >
        <Search className='size-4 shrink-0 text-[var(--text-icon)]' />
        <Command.Input
          ref={ref}
          className='-ml-1 h-8 min-w-0 flex-1 cursor-text bg-transparent indent-1 text-sm text-[var(--text-primary)] outline-hidden placeholder:text-[var(--text-muted)] focus:outline-hidden'
          {...props}
        />
      </div>
    )
  }
)

CommandSearch.displayName = 'CommandSearch'

/**
 * Scrollable command list with the shared edge fade. The search field floats over
 * the list's top 48px (`pt-12` keeps the first row clear of it), so the top band
 * is inset by that height: while scrolled, rows are fully hidden under the field
 * and fade in just beneath it. At rest neither edge fades, so the first group's
 * heading and the last row are never fogged on a list that has not moved. Rows and headings
 * scroll into view 48px down, so arrowing up never parks the selection under the field.
 * Groups sit 16px apart and their rows 2px apart.
 */
export const CommandFadedList = forwardRef<HTMLDivElement, CommandListProps>(
  function CommandFadedList({ className, ...props }, ref) {
    const listRef = useRef<HTMLDivElement | null>(null)
    const edges = useScrollEdges(listRef)

    const setRefs = useCallback(
      (node: HTMLDivElement | null) => {
        listRef.current = node
        if (typeof ref === 'function') ref(node)
        else if (ref) ref.current = node
      },
      [ref]
    )

    return (
      <Command.List
        ref={setRefs}
        className={cn(
          'overflow-x-hidden overflow-y-auto px-1.5 pt-12 pb-1.5 [--scroll-fade-inset:3rem] [&_[cmdk-group-heading]]:scroll-mt-12 [&_[cmdk-group-items]]:flex [&_[cmdk-group-items]]:flex-col [&_[cmdk-group-items]]:gap-0.5 [&_[cmdk-group]+[cmdk-group]]:mt-4 [&_[cmdk-item]]:scroll-mt-12 [&_[cmdk-item]]:scroll-mb-1.5',
          scrollFadeClass,
          className
        )}
        {...scrollFadeAttributes(edges)}
        {...props}
      />
    )
  }
)

CommandFadedList.displayName = 'CommandFadedList'

interface BlocksGroupProps {
  items: SearchBlockItem[]
  onSelect: (block: SearchBlockItem) => void
  heading?: string | null
}

/** The selector's block group. */
export const BlocksGroup = memo(function BlocksGroup({
  items,
  onSelect,
  heading = 'Blocks',
}: BlocksGroupProps) {
  if (items.length === 0) return null
  return (
    <Command.Group heading={heading ?? undefined} className={CANVAS_GROUP_HEADING_CLASSNAME}>
      {items.map((block) => (
        <MemoizedCommandItem
          key={block.id}
          value={`${block.name} block-${block.id}`}
          onSelect={() => onSelect(block)}
          icon={block.icon}
          bgColor={block.bgColor}
          blockType={block.type}
          label={block.name}
          size='canvas'
        />
      ))}
    </Command.Group>
  )
})

interface ToolsGroupProps {
  items: SearchBlockItem[]
  onSelect: (tool: SearchBlockItem) => void
}

/** The selector's tool group. */
export const ToolsGroup = memo(function ToolsGroup({ items, onSelect }: ToolsGroupProps) {
  if (items.length === 0) return null
  return (
    <Command.Group heading='Tools' className={CANVAS_GROUP_HEADING_CLASSNAME}>
      {items.map((tool) => (
        <MemoizedCommandItem
          key={tool.id}
          value={`${tool.name} tool-${tool.id}`}
          onSelect={() => onSelect(tool)}
          icon={tool.icon}
          bgColor={tool.bgColor}
          blockType={tool.type}
          label={tool.name}
          size='canvas'
        />
      ))}
    </Command.Group>
  )
})
