'use client'

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuEmpty, MenuLoadingRow } from '@sim/emcn'
import { AgentSkillsIcon, McpIcon } from '@/components/icons'
import { getManagedMcpConnectorIcon } from '@/lib/credential-groups/managed-mcp-connector-icons'
import {
  CaretMenuAnchor,
  CursorRow,
  restoreComposerCaret,
  useCaretListbox,
  useCursorRowInView,
} from '@/app/workspace/[workspaceId]/home/components/user-input/components/caret-menu'
import type { McpServer } from '@/hooks/queries/mcp'
import type { SkillOption } from '@/hooks/queries/skills'

/**
 * Imperative handle for driving the skills menu from the host textarea's
 * keyboard handler. Mirrors the shape of `PlusMenuHandle` but exposes only
 * the operations the slash-trigger flow needs.
 */
export interface SkillsMenuHandle {
  /** Opens the menu, optionally anchored at a caret position. */
  open: (anchor?: { left: number; top: number }) => void
  /** Closes the menu. */
  close: () => void
  /** Moves the active highlight by `delta` rows (wrapping). */
  moveActive: (delta: number) => void
  /**
   * Selects the active row: `selected`, `empty` when nothing matches, or `hydrating` while the
   * skills are still loading, since the best match may not have arrived yet and the typed text
   * must not be sent.
   */
  selectActive: () => 'selected' | 'empty' | 'hydrating'
}

interface SkillsMenuDropdownProps {
  /** Skills available in the current workspace. */
  skills: SkillOption[]
  /** The skills are still loading, so an empty match is not final yet. */
  isLoading?: boolean
  /** Connected MCP servers available in the current workspace. */
  mcpServers: McpServer[]
  /** Called when a skill row is chosen (click / keyboard). */
  onSkillSelect: (skill: SkillOption) => void
  /** Called when an MCP server row is chosen. */
  onMcpSelect: (server: McpServer) => void
  /** Called when the menu closes so the host can reset slash state. */
  onClose: () => void
  /** Host textarea — focus is restored to it on close. */
  textareaRef: React.RefObject<HTMLTextAreaElement | null>
  /** Shared caret position restored after the dormant focus trap closes. */
  pendingCursorRef: React.MutableRefObject<number | null>
  /** Active `/`-query used to filter the list (case-insensitive substring). */
  slashQuery?: string
}

/**
 * Floating autocomplete list of workspace skills, anchored at the caret. It
 * mirrors the anchored-trigger + dormant-focus-trap pattern of
 * `PlusMenuDropdown` so the textarea keeps focus and typing continues
 * uninterrupted while the user navigates skills with the keyboard.
 */
export const SkillsMenuDropdown = React.memo(
  React.forwardRef<SkillsMenuHandle, SkillsMenuDropdownProps>(function SkillsMenuDropdown(
    {
      skills,
      isLoading = false,
      mcpServers,
      onSkillSelect,
      onMcpSelect,
      onClose,
      textareaRef,
      pendingCursorRef,
      slashQuery,
    },
    ref
  ) {
    const [open, setOpen] = useState(false)
    const [anchorPos, setAnchorPos] = useState<{ left: number; top: number } | null>(null)
    const [activeIndex, setActiveIndex] = useState(0)
    const contentRef = useRef<HTMLDivElement>(null)

    const filteredItems = useMemo(() => {
      const q = (slashQuery ?? '').toLowerCase().trim()
      const items = [
        ...skills.map((skill) => ({ kind: 'skill' as const, item: skill })),
        ...mcpServers.map((server) => ({ kind: 'mcp' as const, item: server })),
      ]
      if (!q) return items
      return items.filter(
        ({ item }) =>
          item.name.toLowerCase().includes(q) ||
          ('workspaceName' in item &&
            typeof item.workspaceName === 'string' &&
            item.workspaceName.toLowerCase().includes(q))
      )
    }, [skills, mcpServers, slashQuery])

    const filteredItemsRef = useRef(filteredItems)
    filteredItemsRef.current = filteredItems
    const activeIndexRef = useRef(activeIndex)
    activeIndexRef.current = activeIndex
    const isLoadingRef = useRef(isLoading)
    isLoadingRef.current = isLoading

    const doOpen = useCallback((anchor?: { left: number; top: number }) => {
      if (anchor) setAnchorPos(anchor)
      setOpen(true)
      setActiveIndex(0)
    }, [])

    const doClose = useCallback(() => {
      setOpen(false)
    }, [])

    const handleSelect = useCallback(
      (target: (typeof filteredItems)[number]) => {
        if (target.kind === 'skill') onSkillSelect(target.item)
        else onMcpSelect(target.item)
        setOpen(false)
        setActiveIndex(0)
      },
      [onSkillSelect, onMcpSelect]
    )

    const handleSelectRef = useRef(handleSelect)
    handleSelectRef.current = handleSelect

    React.useImperativeHandle(
      ref,
      () => ({
        open: doOpen,
        close: doClose,
        moveActive: (delta: number) => {
          const items = filteredItemsRef.current
          if (items.length === 0) return
          setActiveIndex((i) => {
            const next = i + delta
            if (next < 0) return items.length - 1
            if (next >= items.length) return 0
            return next
          })
        },
        selectActive: () => {
          if (isLoadingRef.current) return 'hydrating'
          const items = filteredItemsRef.current
          const target = items[activeIndexRef.current] ?? items[0]
          if (!target) return 'empty'
          handleSelectRef.current(target)
          return 'selected'
        },
      }),
      [doOpen, doClose]
    )

    // Reset highlight to the top whenever the query changes so the best match
    // is always selected as the user types.
    useEffect(() => {
      setActiveIndex(0)
    }, [slashQuery])

    useCursorRowInView(contentRef, activeIndex, filteredItems)
    const { listboxId, optionId } = useCaretListbox(
      textareaRef,
      open,
      activeIndex,
      filteredItems.length
    )

    const handleOpenChange = (isOpen: boolean) => {
      setOpen(isOpen)
      if (!isOpen) {
        setAnchorPos(null)
        setActiveIndex(0)
        onClose()
      }
    }

    // Preventing the mount auto-focus keeps the textarea focused and leaves the
    // Radix focus trap dormant, so typing continues uninterrupted.
    const handleOpenAutoFocus = (e: Event) => {
      e.preventDefault()
    }

    return (
      <DropdownMenu open={open} onOpenChange={handleOpenChange}>
        <CaretMenuAnchor anchor={anchorPos} />
        <DropdownMenuContent
          ref={contentRef}
          align='start'
          side='top'
          sideOffset={8}
          avoidCollisions
          collisionPadding={8}
          width='menu'
          role='listbox'
          id={listboxId}
          aria-label='Skills and MCP servers'
          className='flex max-w-[calc(100vw-32px)] flex-col overflow-hidden'
          onCloseAutoFocus={restoreComposerCaret(textareaRef, pendingCursorRef)}
          onOpenAutoFocus={handleOpenAutoFocus}
        >
          <div className='min-h-0 flex-1 overflow-y-auto overscroll-none'>
            {filteredItems.length > 0 ? (
              filteredItems.map((target, index) => {
                const McpServerIcon =
                  target.kind === 'mcp' && target.item.managedConnectorId
                    ? getManagedMcpConnectorIcon(target.item.managedConnectorId)
                    : McpIcon
                return (
                  <CursorRow
                    id={optionId(index)}
                    key={`${target.kind}:${target.kind === 'skill' ? target.item.workspaceId : ''}:${target.item.id}`}
                    index={index}
                    active={index === activeIndex}
                    onHighlight={setActiveIndex}
                    onSelect={() => handleSelect(target)}
                  >
                    {target.kind === 'skill' ? <AgentSkillsIcon /> : <McpServerIcon />}
                    <span>{target.item.name}</span>
                    {target.kind === 'skill' && target.item.workspaceName && (
                      <span className='ml-auto text-caption leading-4.5 text-[var(--text-muted)]'>
                        {target.item.workspaceName}
                      </span>
                    )}
                  </CursorRow>
                )
              })
            ) : isLoading ? (
              <MenuLoadingRow />
            ) : (
              <DropdownMenuEmpty>
                {slashQuery?.trim()
                  ? 'No matching skills or MCP servers'
                  : 'No skills or MCP servers yet'}
              </DropdownMenuEmpty>
            )}
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
    )
  })
)
