'use client'

import { useEffect, useState } from 'react'
import { Chip } from '@sim/emcn'
import { MessageSquareText } from '@sim/emcn/icons'
import type { Editor } from '@tiptap/react'
import { useEditorState } from '@tiptap/react'
import { createPortal } from 'react-dom'
import type { CommentRange } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/comments/anchors'

/** Gap between the selection's top edge and the button. */
const OFFSET_PX = 8
/** Keeps the button on screen when the selection starts at the very top of the viewport. */
const MIN_TOP_PX = 8
const BUTTON_HEIGHT_PX = 30

interface SelectionTarget {
  range: CommentRange
  top: number
  left: number
}

/** The browser's selection inside the editor, as document positions and a place for the button. */
function readSelectionTarget(editor: Editor): SelectionTarget | null {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null
  const domRange = selection.getRangeAt(0)
  const root = editor.view.dom
  if (!root.contains(domRange.startContainer) || !root.contains(domRange.endContainer)) return null
  const from = editor.view.posAtDOM(domRange.startContainer, domRange.startOffset)
  const to = editor.view.posAtDOM(domRange.endContainer, domRange.endOffset)
  if (to <= from) return null
  const rect = domRange.getBoundingClientRect()
  return {
    range: { from, to },
    top: Math.max(MIN_TOP_PX, rect.top - BUTTON_HEIGHT_PX - OFFSET_PX),
    left: rect.left + rect.width / 2,
  }
}

function sameTarget(a: SelectionTarget | null, b: SelectionTarget | null): boolean {
  if (!a || !b) return a === b
  return (
    a.range.from === b.range.from &&
    a.range.to === b.range.to &&
    a.top === b.top &&
    a.left === b.left
  )
}

interface SelectionCommentButtonProps {
  editor: Editor
  onComment: (range: CommentRange) => void
}

/**
 * The comment affordance for a document the viewer can read but not edit. A read-only editor never
 * takes focus, so the formatting toolbar (which follows the editor's own selection) cannot appear;
 * this follows the browser's selection instead and offers only Comment. While the document is
 * editable it renders nothing and the toolbar's Comment button takes over.
 */
export function SelectionCommentButton({ editor, onComment }: SelectionCommentButtonProps) {
  const isEditable = useEditorState({ editor, selector: ({ editor: e }) => e.isEditable })
  const [target, setTarget] = useState<SelectionTarget | null>(null)

  useEffect(() => {
    if (isEditable) return
    let frame = 0
    const update = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        let next: SelectionTarget | null = null
        if (!editor.isDestroyed && editor.isInitialized) {
          try {
            next = readSelectionTarget(editor)
          } catch {
            next = null
          }
        }
        setTarget((current) => (sameTarget(current, next) ? current : next))
      })
    }
    update()
    document.addEventListener('selectionchange', update)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('selectionchange', update)
    }
  }, [editor, isEditable])

  const visibleTarget = isEditable ? null : target
  const showing = visibleTarget !== null
  useEffect(() => {
    if (!showing) return
    const reposition = () =>
      setTarget((current) => {
        if (!current || editor.isDestroyed) return current
        let next: SelectionTarget | null = null
        try {
          next = readSelectionTarget(editor)
        } catch {
          next = null
        }
        return sameTarget(current, next) ? current : next
      })
    window.addEventListener('scroll', reposition, true)
    window.addEventListener('resize', reposition)
    return () => {
      window.removeEventListener('scroll', reposition, true)
      window.removeEventListener('resize', reposition)
    }
  }, [editor, showing])

  if (!visibleTarget) return null

  return createPortal(
    <div
      className='-translate-x-1/2 fixed z-[var(--z-dropdown)]'
      style={{ top: visibleTarget.top, left: visibleTarget.left }}
    >
      <Chip
        variant='border-shadow'
        leftIcon={MessageSquareText}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          onComment(visibleTarget.range)
          window.getSelection()?.removeAllRanges()
          setTarget(null)
        }}
      >
        Comment
      </Chip>
    </div>,
    document.body
  )
}
