import { lazy, Suspense, useContext, useEffect, useState } from 'react'
import {
  chipVariants,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  toast,
  useCopyToClipboard,
} from '@sim/emcn'
import { Check, ChevronDown, Code, Duplicate, Eye, Wrap } from '@sim/emcn/icons'
import type { ReactNodeViewProps } from '@tiptap/react'
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer } from '@tiptap/react'
import { DASHBOARD_EMBED_LANGUAGE } from '@/lib/dashboards/embed-language'
import { DIFF_EMBED_LANGUAGE } from '@/lib/diff/embed-language'
import {
  looksLikeMermaid,
  MermaidDiagram,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/mermaid-diagram'
import { MarkdownCodeBlock } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/code-block-schema'
import { detectLanguage } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/detect-language'
import { MarkdownStreamingContext } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/markdown-streaming-context'
import { ToolbarButton } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/menus/toolbar-button'
import { useEditorEditable } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/use-editor-editable'

/** Kept out of every rich-markdown surface's graph until a document actually holds a dashboard. */
const DashboardEmbed = lazy(() =>
  import('@/components/dashboards/dashboard-embed').then((m) => ({ default: m.DashboardEmbed }))
)
const DiffEmbed = lazy(() =>
  import('@/components/diff/diff-embed').then((m) => ({ default: m.DiffEmbed }))
)

const PLAIN = 'plain'
const MERMAID = 'mermaid'

/** Languages the Prism highlighter has registered (see {@link CodeBlockHighlight}). Every non-plain
 * value MUST have a grammar registered in {@link CodeBlockHighlight} — enforced by a unit test. */
const LANGUAGE_OPTIONS = [
  { value: PLAIN, label: 'Plain text' },
  { value: 'bash', label: 'Bash' },
  { value: 'c', label: 'C' },
  { value: 'cpp', label: 'C++' },
  { value: 'csharp', label: 'C#' },
  { value: 'css', label: 'CSS' },
  { value: 'go', label: 'Go' },
  { value: 'java', label: 'Java' },
  { value: 'javascript', label: 'JavaScript' },
  { value: 'json', label: 'JSON' },
  { value: 'markup', label: 'HTML' },
  { value: 'php', label: 'PHP' },
  { value: 'python', label: 'Python' },
  { value: 'ruby', label: 'Ruby' },
  { value: 'rust', label: 'Rust' },
  { value: 'sql', label: 'SQL' },
  { value: 'typescript', label: 'TypeScript' },
  { value: 'yaml', label: 'YAML' },
] as const

/**
 * Code block view. On a prose surface plain code carries a header row, as a chat reply's code
 * block does: the language (a picker while editable) and the line-wrap and copy actions; a bare
 * host gets them as hover controls. When the block holds
 * Mermaid — tagged ```mermaid or {@link looksLikeMermaid auto-detected} — it renders as a diagram
 * whenever the cursor is outside it (and always in read-only), and as editable source while the
 * cursor is inside, re-rendering on blur (the Linear/GitHub model). The source `<pre>` stays mounted
 * (hidden behind the diagram) so ProseMirror keeps managing its contentDOM, and the node remains an
 * ordinary code block, so markdown round-trips unchanged. A ```dashboard fence renders live
 * dashboard panels the same way.
 */
function CodeBlockView({ node, updateAttributes, editor, getPos }: ReactNodeViewProps) {
  const [wrap, setWrap] = useState(() => node.attrs.language === DIFF_EMBED_LANGUAGE)
  const [menuOpen, setMenuOpen] = useState(false)
  const [editingInline, setEditingInline] = useState(false)
  const [peekSource, setPeekSource] = useState(false)
  const { copied, copy } = useCopyToClipboard()
  const editable = useEditorEditable(editor)
  const isStreaming = useContext(MarkdownStreamingContext)

  const explicitLanguage = node.attrs.language as string | null
  const text = node.textContent
  const isMermaid = explicitLanguage === MERMAID || (!explicitLanguage && looksLikeMermaid(text))
  const isDashboard = explicitLanguage === DASHBOARD_EMBED_LANGUAGE
  const isDiff = explicitLanguage === DIFF_EMBED_LANGUAGE
  const isRendered = isMermaid || isDashboard || isDiff

  // Editable Mermaid shows source while the caret is focused inside the block and re-renders the
  // diagram on blur (the Linear/GitHub model). The Show source / Show diagram control drives this by
  // focusing into / blurring the block; read-only uses {@link peekSource} since there is no caret.
  useEffect(() => {
    if (!isRendered || !editable) {
      setEditingInline(false)
      return
    }
    const sync = () => {
      const pos = typeof getPos === 'function' ? getPos() : null
      if (typeof pos !== 'number') {
        setEditingInline(false)
        return
      }
      const size = editor.state.doc.nodeAt(pos)?.nodeSize ?? 0
      const { from } = editor.state.selection
      setEditingInline(editor.isFocused && from > pos && from < pos + size)
    }
    sync()
    editor.on('selectionUpdate', sync)
    editor.on('focus', sync)
    editor.on('blur', sync)
    return () => {
      editor.off('selectionUpdate', sync)
      editor.off('focus', sync)
      editor.off('blur', sync)
    }
  }, [editor, getPos, isRendered, editable])

  const showSource = editable ? editingInline : peekSource
  const showRendered = isRendered && text.trim().length > 0 && !showSource

  // Skip language detection on rendered blocks — the picker/label never render there.
  const language = explicitLanguage ?? (isRendered ? null : detectLanguage(text)) ?? PLAIN
  const label =
    LANGUAGE_OPTIONS.find((option) => option.value === language)?.label ??
    explicitLanguage ??
    'Plain text'

  const toggleSource = () => {
    if (!editable) {
      setPeekSource((value) => !value)
      return
    }
    const pos = typeof getPos === 'function' ? getPos() : null
    if (typeof pos !== 'number') return
    if (editingInline) {
      // Back to the diagram: select the whole node (reliable, and shows the same ring) rather than
      // relying on a blur event to fire.
      editor.commands.setNodeSelection(pos)
      return
    }
    editor
      .chain()
      .focus()
      .setTextSelection(pos + 1)
      .run()
  }

  /**
   * A prose surface frames plain code with a header row, as a chat reply's code block is. A bare
   * host (the canvas Note) paints its own code surface, so it keeps the hover controls.
   */
  const hasHeader = !isRendered && editor.view.dom.classList.contains('sim-prose')

  const languageControl = editable ? (
    // Editable: a language picker. Read-only: a static label — selecting a language calls
    // updateAttributes, which would mutate a doc that must not change.
    <DropdownMenu onOpenChange={setMenuOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type='button'
          aria-label='Code language'
          className={cn(
            chipVariants({ size: 'sm', trailing: true }),
            'text-[var(--text-muted)] data-[state=open]:bg-[var(--surface-active)] data-[state=open]:text-[var(--text-primary)]'
          )}
        >
          {label}
          <ChevronDown className='size-3.5 text-[var(--text-icon)]' />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={hasHeader ? 'start' : 'end'}>
        {LANGUAGE_OPTIONS.map((option) => (
          <DropdownMenuItem
            key={option.value}
            onSelect={() =>
              updateAttributes({ language: option.value === PLAIN ? null : option.value })
            }
          >
            {option.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  ) : (
    <span
      className={cn(
        'text-caption text-[var(--text-muted)]',
        !hasHeader && 'flex h-6 items-center px-1.5'
      )}
    >
      {label}
    </span>
  )
  const wrapButton = (isDiff || (!isRendered && editable)) && (
    <ToolbarButton
      icon={Wrap}
      label='Toggle line wrap'
      isActive={wrap}
      onClick={() => setWrap((value) => !value)}
    />
  )
  const copyButton = (
    <ToolbarButton
      icon={copied ? Check : Duplicate}
      label={copied ? 'Copied' : isDiff ? 'Copy diff' : 'Copy code'}
      onClick={() =>
        void copy(text).then((ok) => {
          if (!ok) toast.error(isDiff ? "Couldn't copy diff" : "Couldn't copy code")
        })
      }
    />
  )

  return (
    <NodeViewWrapper className={cn('group relative', hasHeader && 'sim-prose-code-block')}>
      {hasHeader ? (
        <div
          className={cn(
            'flex items-center justify-between gap-2 py-1.5 pr-2',
            editable ? 'pl-2.5' : 'pl-4'
          )}
          contentEditable={false}
        >
          {languageControl}
          <div className='flex items-center gap-0.5'>
            {wrapButton}
            {copyButton}
          </div>
        </div>
      ) : (
        <div
          className={cn(
            'absolute top-1.5 right-2 z-10 flex items-center gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 [@media(any-pointer:coarse)]:opacity-100 [@media(hover:none)]:opacity-100',
            isDiff && showRendered && 'top-3 right-3 opacity-100',
            isRendered && showSource && 'static mb-1 justify-end opacity-100',
            menuOpen && 'opacity-100'
          )}
          contentEditable={false}
        >
          {isRendered ? (
            <ToolbarButton
              icon={showSource ? Eye : Code}
              label={
                showSource
                  ? isDashboard
                    ? 'Show dashboard'
                    : isDiff
                      ? 'Show diff'
                      : 'Show diagram'
                  : 'Show source'
              }
              onClick={toggleSource}
            />
          ) : (
            languageControl
          )}
          {wrapButton}
          {copyButton}
        </div>
      )}
      <pre
        className={cn('code-editor-theme', !hasHeader && 'pr-20', showRendered && 'hidden')}
        data-wrap={wrap}
      >
        <NodeViewContent<'code'> as='code' />
      </pre>
      {showRendered && (
        // Select the whole node instead of placing a caret, which would flip the block to source.
        // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- pointer only: a mouse press on the rendered view selects the node; the keyboard selects it through the editor
        <div
          contentEditable={false}
          className={cn(isDashboard && 'dashboard-embed', isDiff && 'diff-embed')}
          onMouseDown={(event) => {
            const target = event.target
            if (!(target instanceof Element) || !event.currentTarget.contains(target)) return
            if (target.closest('button, input')) return
            event.preventDefault()
            const pos = typeof getPos === 'function' ? getPos() : null
            if (typeof pos === 'number') editor.commands.setNodeSelection(pos)
          }}
        >
          {isDashboard ? (
            <Suspense fallback={null}>
              <DashboardEmbed source={text} isStreaming={isStreaming} />
            </Suspense>
          ) : isDiff ? (
            <Suspense fallback={null}>
              <DiffEmbed source={text} isStreaming={isStreaming} wrapLines={wrap} />
            </Suspense>
          ) : (
            <MermaidDiagram definition={text} className='mermaid-diagram-frame' />
          )}
        </div>
      )}
    </NodeViewWrapper>
  )
}

/**
 * Code block with a header row (language picker, line-wrap toggle, copy). The
 * `language` attribute drives {@link CodeBlockHighlight}'s Prism highlighting and serializes to
 * the ```lang fence on save; wrap is a view-only preference.
 */
export const CodeBlockWithLanguage = MarkdownCodeBlock.extend({
  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockView)
  },
})
