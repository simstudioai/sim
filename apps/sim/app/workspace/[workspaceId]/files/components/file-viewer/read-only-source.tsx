'use client'

import { useRef } from 'react'
import { CodeEditor, type CodeEditorHandle } from '@/components/code-editor/code-editor'
import {
  FindButton,
  useCodeFind,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/file-find'
import { sourceLanguage } from '@/app/workspace/[workspaceId]/files/components/file-viewer/source-language'

interface ReadOnlySourceProps {
  content: string
  name: string
  type: string
  /** Focus the source on mount, so Cmd/Ctrl+F searches all of it rather than the rows on screen. */
  autoFocus?: boolean
  /** Whether this source claims Cmd/Ctrl+F. */
  enableFind?: boolean
}

/** A text file's source, highlighted and virtualized, with no way to edit it. */
export function ReadOnlySource({
  content,
  name,
  type,
  autoFocus,
  enableFind = false,
}: ReadOnlySourceProps) {
  const language = sourceLanguage({ name, type })
  const surfaceRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<CodeEditorHandle>(null)
  const openFind = useCodeFind(enableFind, editorRef, surfaceRef)
  return (
    <div ref={surfaceRef} className='min-h-0 w-full flex-1'>
      {enableFind && <FindButton onOpen={openFind} />}
      <CodeEditor
        key={language}
        ref={editorRef}
        value={content}
        fileName={name}
        language={language}
        readOnly
        autoFocus={autoFocus}
        pageGutter
      />
    </div>
  )
}
