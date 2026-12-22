'use client'

import type { Editor } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { useEditorState } from '@tiptap/react'
import {
  CONTENTS_DEPTH,
  ContentsMenu,
  type FileHeading,
} from '@/components/file-viewer/contents-menu'
import { FileControls } from '@/components/file-viewer/file-controls'
import { FindButton } from '@/components/file-viewer/file-find'

/** Whether a node is a heading Contents lists: one that says something. */
function isListed(node: ProseMirrorNode): boolean {
  return (
    node.type.name === 'heading' &&
    node.attrs.level <= CONTENTS_DEPTH &&
    node.textContent.trim() !== ''
  )
}

/** Asked on every edit, so it stops at the first. */
function hasHeading({ state }: Editor): boolean {
  let found = false
  state.doc.descendants((node) => {
    found ||= isListed(node)
    return !found && !node.isTextblock
  })
  return found
}

/** The document's headings, each scrolling the editor to itself. */
function readHeadings({ state, view }: Editor): FileHeading[] {
  const headings: FileHeading[] = []
  state.doc.descendants((node, pos) => {
    if (isListed(node))
      headings.push({
        title: node.textContent.trim(),
        level: node.attrs.level,
        onSelect: () => {
          const heading = view.nodeDOM(pos)
          if (heading instanceof HTMLElement)
            heading.scrollIntoView({ behavior: 'smooth', block: 'start' })
        },
      })
    return !node.isTextblock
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
    selector: ({ editor: current }) => !current.isDestroyed && hasHeading(current),
  })
  return (
    <FileControls side='start'>
      <FindButton onOpen={onFind} />
      {hasHeadings && <ContentsMenu headings={() => readHeadings(editor)} />}
    </FileControls>
  )
}
