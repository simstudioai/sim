'use client'

import { useEffect, useRef, useState } from 'react'
import { autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom'
import { Chip } from '@sim/emcn'
import { MessageSquareText } from '@sim/emcn/icons'
import type { Editor } from '@tiptap/react'
import { useEditorState } from '@tiptap/react'
import { createPortal } from 'react-dom'
import type { CommentRange } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/comments/anchors'

/** The browser's selection inside the editor, as document positions and the DOM range it covers. */
function readSelection(editor: Editor): { range: CommentRange; domRange: Range } | null {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null
  const domRange = selection.getRangeAt(0)
  const root = editor.view.dom
  if (!root.contains(domRange.startContainer) || !root.contains(domRange.endContainer)) return null
  const from = editor.view.posAtDOM(domRange.startContainer, domRange.startOffset)
  const to = editor.view.posAtDOM(domRange.endContainer, domRange.endOffset)
  return to > from ? { range: { from, to }, domRange } : null
}

interface SelectionCommentButtonProps {
  editor: Editor
  onComment: (range: CommentRange) => void
}

/**
 * The comment affordance for a document the viewer can read but not edit. A read-only editor never
 * takes focus, so the formatting toolbar (which follows the editor's own selection) cannot appear;
 * this follows the browser's selection instead and offers only Comment, placed like the editor's
 * other floating controls. While the document is editable it renders nothing and the toolbar's
 * Comment button takes over.
 */
export function SelectionCommentButton({ editor, onComment }: SelectionCommentButtonProps) {
  const isEditable = useEditorState({ editor, selector: ({ editor: e }) => e.isEditable })
  const [range, setRange] = useState<CommentRange | null>(null)
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null)
  const domRangeRef = useRef<Range | null>(null)
  const floatingRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (isEditable) return
    let frame = 0
    const update = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        let next: ReturnType<typeof readSelection> = null
        if (!editor.isDestroyed && editor.isInitialized) {
          try {
            next = readSelection(editor)
          } catch {
            next = null
          }
        }
        domRangeRef.current = next?.domRange ?? null
        setRange((current) =>
          current && next && current.from === next.range.from && current.to === next.range.to
            ? current
            : (next?.range ?? null)
        )
      })
    }
    update()
    document.addEventListener('selectionchange', update)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('selectionchange', update)
    }
  }, [editor, isEditable])

  const visibleRange = isEditable ? null : range
  useEffect(() => {
    const floating = floatingRef.current
    if (!visibleRange || !floating) return
    const reference = {
      getBoundingClientRect: () => domRangeRef.current?.getBoundingClientRect() ?? new DOMRect(),
      contextElement: editor.view.dom,
    }
    let active = true
    const cleanup = autoUpdate(reference, floating, () => {
      computePosition(reference, floating, {
        strategy: 'fixed',
        placement: 'top',
        middleware: [offset(8), flip({ padding: 8 }), shift({ padding: 8 })],
      }).then(({ x, y }) => {
        if (active) setPosition({ x, y })
      })
    })
    return () => {
      active = false
      cleanup()
    }
  }, [editor, visibleRange])

  if (!visibleRange) return null

  return createPortal(
    <div
      ref={floatingRef}
      className='fixed top-0 left-0 z-[var(--z-dropdown)]'
      style={{
        transform: position ? `translate(${position.x}px, ${position.y}px)` : undefined,
        visibility: position ? 'visible' : 'hidden',
      }}
    >
      <Chip
        variant='border-shadow'
        leftIcon={MessageSquareText}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          onComment(visibleRange)
          window.getSelection()?.removeAllRanges()
          setRange(null)
        }}
      >
        Comment
      </Chip>
    </div>,
    document.body
  )
}
