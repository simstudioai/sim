import { CodeEditor } from '@/components/code-editor/code-editor'
import { sourceLanguage } from '@/app/workspace/[workspaceId]/files/components/file-viewer/source-language'

interface ReadOnlySourceProps {
  content: string
  name: string
  type: string
  /** Focus the source on mount, so Cmd/Ctrl+F searches all of it rather than the rows on screen. */
  autoFocus?: boolean
}

/** A text file's source, highlighted and virtualized, with no way to edit it. */
export function ReadOnlySource({ content, name, type, autoFocus }: ReadOnlySourceProps) {
  const language = sourceLanguage({ name, type })
  return (
    <div className='min-h-0 w-full flex-1'>
      <CodeEditor
        key={language}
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
