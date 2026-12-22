'use client'

import type { Editor } from '@tiptap/core'
import { useEditorState } from '@tiptap/react'
import {
  CONTENTS_DEPTH,
  ContentsMenu,
  type FileHeading,
} from '@/components/file-viewer/contents-menu'
import { FileControls } from '@/components/file-viewer/file-controls'
import { FindButton } from '@/components/file-viewer/file-find'

/** The document's headings that say anything, each scrolling the editor to itself. */
function readHeadings({ state, view }: Editor): FileHeading[] {
  const headings: FileHeading[] = []
  state.doc.descendants((node, pos) => {
    if (node.type.name !== 'heading') return !node.isTextblock
    const title = node.textContent.trim()
    if (title && node.attrs.level <= CONTENTS_DEPTH)
      headings.push({
        title,
        level: node.attrs.level,
        onSelect: () => {
          const heading = view.nodeDOM(pos)
          if (heading instanceof HTMLElement)
            heading.scrollIntoView({ behavior: 'smooth', block: 'start' })
        },
      })
    return false
  })
  return headings
}

interface MarkdownNavigationProps {
  editor: Editor
  onFind: () => void
}

/** What moves a reader through the document, at the start of the file's bar: find and its contents. */
export function MarkdownNavigation({ editor, onFind }: MarkdownNavigationProps) {
  const hasHeadings = useEditorState({
    editor,
    selector: ({ editor: current }) => !current.isDestroyed && readHeadings(current).length > 0,
  })
  return (
    <FileControls side='start'>
      <FindButton onOpen={onFind} />
      {hasHeadings && <ContentsMenu headings={() => readHeadings(editor)} />}
    </FileControls>
  )
}
