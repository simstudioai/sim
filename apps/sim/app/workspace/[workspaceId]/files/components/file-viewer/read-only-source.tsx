import { CodeEditor } from '@/components/code-editor/code-editor'
import { languageOverride } from '@/app/workspace/[workspaceId]/files/components/file-viewer/source-language'

interface ReadOnlySourceProps {
  content: string
  name: string
  type: string
  /** Focus the source on mount, so Cmd/Ctrl+F searches all of it rather than the rows on screen. */
  autoFocus?: boolean
}

/** A text file's source, highlighted and virtualized, with no way to edit it. */
export function ReadOnlySource({ content, name, type, autoFocus }: ReadOnlySourceProps) {
  return (
    <div className='min-h-0 w-full flex-1'>
      <CodeEditor
        value={content}
        fileName={name}
        language={languageOverride({ name, type })}
        readOnly
        autoFocus={autoFocus}
      />
    </div>
  )
}
