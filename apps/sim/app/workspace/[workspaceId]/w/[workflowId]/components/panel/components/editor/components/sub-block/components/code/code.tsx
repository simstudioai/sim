import type { ReactElement } from 'react'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  calculateGutterWidth,
  cn,
  Code as CodeEditor,
  CODE_LINE_HEIGHT_PX,
  CopyButton,
  getCodeEditorProps,
} from '@sim/emcn'
import { highlight, languages } from '@sim/emcn/prism'
import { createLogger } from '@sim/logger'
import Editor from 'react-simple-code-editor'
import { CodeLanguage } from '@/lib/execution/languages'
import {
  isLikelyReferenceSegment,
  splitReferenceSegment,
  SYSTEM_REFERENCE_PREFIXES,
} from '@/lib/workflows/sanitization/references'
import { useWorkflowScope } from '@/app/workspace/[workspaceId]/providers/workflow-scope-provider'
import { WORKFLOW_SEARCH_HIGHLIGHT_CLASS } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/constants'
import {
  checkEnvVarTrigger,
  EnvVarDropdown,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/env-var-dropdown'
import {
  getValidWorkflowSearchRange,
  type WorkflowSearchTextHighlight,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/formatted-text'
import {
  maskSecretText,
  shouldMaskSecretValue,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/password-mask'
import {
  checkTagTrigger,
  TagDropdown,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/tag-dropdown/tag-dropdown'
import { getActiveWorkflowSearchHighlight } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/workflow-search-highlight'
import { useSubBlockValue } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/hooks/use-sub-block-value'
import { useActiveSearchTarget } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/providers/active-search-target-provider'
import {
  escapeHtml,
  type HighlightPlaceholder,
  restoreCursorAfterInsertion,
  restoreHighlightPlaceholders,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/utils'
import { useAccessibleReferencePrefixes } from '@/app/workspace/[workspaceId]/w/[workflowId]/hooks/use-accessible-reference-prefixes'
import { normalizeName } from '@/executor/constants'
import { createEnvVarPattern, createReferencePattern } from '@/executor/utils/reference-validation'
import { useTagSelection } from '@/hooks/kb/use-tag-selection'
import { createShouldHighlightEnvVar, useAvailableEnvVarKeys } from '@/hooks/use-available-env-vars'
import { useCodeUndoRedo } from '@/hooks/use-code-undo-redo'
import { useWorkflowStore } from '@/stores/workflows/workflow/store'

const logger = createLogger('Code')

/**
 * Line height constant for consistent rendering.
 */
const LINE_HEIGHT_PX = CODE_LINE_HEIGHT_PX

/**
 * Applies dark mode styling to Prism.js syntax tokens.
 * Note: Most styling is now handled via code-dark-theme.css
 * @param highlightedCode - The HTML string with Prism.js highlighting
 * @returns The HTML string with dark mode styles applied
 */
const applyDarkModeTokenStyling = (highlightedCode: string): string => {
  // CSS file now handles token styling with higher specificity
  return highlightedCode
}

const WORKFLOW_SEARCH_MATCH_PLACEHOLDER = '__WORKFLOW_SEARCH_MATCH__'

/**
 * Highlighter that conceals the editor's contents.
 *
 * @remarks
 * `react-simple-code-editor` paints its textarea with a transparent text fill
 * and shows the markup returned by its `highlight` prop instead, so swapping the
 * highlighter is what actually hides a secret — the textarea's own value is
 * never visible.
 *
 * @param codeToHighlight - The plaintext editor contents
 * @returns Escaped markup with every character replaced by a mask glyph
 */
const highlightMaskedCode = (codeToHighlight: string): string =>
  escapeHtml(maskSecretText(codeToHighlight))

/**
 * Creates a syntax highlighter function with custom reference and environment variable highlighting.
 * @param effectiveLanguage - The language to use for syntax highlighting
 * @param shouldHighlightReference - Function to determine if a block reference should be highlighted
 * @param shouldHighlightEnvVar - Function to determine if an env var should be highlighted
 * @returns A function that highlights code with syntax and custom highlights
 */
const createHighlightFunction = (
  effectiveLanguage: 'javascript' | 'python' | 'json' | 'shell',
  shouldHighlightReference: (part: string) => boolean,
  shouldHighlightEnvVar: (varName: string) => boolean,
  workflowSearchHighlight?: WorkflowSearchTextHighlight | null
) => {
  return (codeToHighlight: string): string => {
    const placeholders: HighlightPlaceholder[] = []
    let processedCode = codeToHighlight
    const workflowSearchRange = getValidWorkflowSearchRange(
      codeToHighlight,
      workflowSearchHighlight
    )

    if (workflowSearchRange) {
      processedCode = `${codeToHighlight.slice(0, workflowSearchRange.start)}${WORKFLOW_SEARCH_MATCH_PLACEHOLDER}${codeToHighlight.slice(workflowSearchRange.end)}`
    }

    processedCode = processedCode.replace(createEnvVarPattern(), (match) => {
      const varName = match.slice(2, -2).trim()
      if (shouldHighlightEnvVar(varName)) {
        const placeholder = `__ENV_VAR_${placeholders.length}__`
        placeholders.push({ placeholder, original: match })
        return placeholder
      }
      return match
    })

    processedCode = processedCode.replace(createReferencePattern(), (match) => {
      if (shouldHighlightReference(match)) {
        const placeholder = `__VAR_REF_${placeholders.length}__`
        placeholders.push({ placeholder, original: match })
        return placeholder
      }
      return match
    })

    const lang =
      effectiveLanguage === 'python'
        ? 'python'
        : effectiveLanguage === 'shell'
          ? 'bash'
          : 'javascript'
    let highlightedCode = highlight(processedCode, languages[lang], lang)

    highlightedCode = applyDarkModeTokenStyling(highlightedCode)

    highlightedCode = restoreHighlightPlaceholders(highlightedCode, placeholders)

    if (workflowSearchRange) {
      const matchText = codeToHighlight.slice(workflowSearchRange.start, workflowSearchRange.end)
      highlightedCode = highlightedCode.replace(
        WORKFLOW_SEARCH_MATCH_PLACEHOLDER,
        () => `<mark class="${WORKFLOW_SEARCH_HIGHLIGHT_CLASS}">${escapeHtml(matchText)}</mark>`
      )
    }

    return highlightedCode
  }
}

/**
 * Props for the `Code` editor component.
 */
interface CodeProps {
  blockId: string
  subBlockId: string
  placeholder?: string
  /** Whether to conceal the value except while the editor is focused */
  password?: boolean
  language?: 'javascript' | 'json' | 'python' | 'shell'
  value?: string
  isPreview?: boolean
  previewValue?: string | null
  disabled?: boolean
  readOnly?: boolean
  collapsible?: boolean
  defaultCollapsed?: boolean
  defaultValue?: string | number | boolean | Record<string, unknown> | Array<unknown>
  showCopyButton?: boolean
  onValidationChange?: (isValid: boolean) => void
}

export const Code = memo(function Code({
  blockId,
  subBlockId,
  placeholder = 'Write JavaScript…',
  password = false,
  language = 'javascript',
  value: propValue,
  isPreview = false,
  previewValue,
  disabled = false,
  readOnly = false,
  defaultValue,
  showCopyButton = false,
  onValidationChange,
}: CodeProps) {
  const activeSearchTarget = useActiveSearchTarget()
  const { workspaceId } = useWorkflowScope()

  const [code, setCode] = useState<string>('')
  const [showTags, setShowTags] = useState(false)
  const [showEnvVars, setShowEnvVars] = useState(false)
  const [searchTerm, setSearchTerm] = useState('')
  const [cursorPosition, setCursorPosition] = useState(0)
  const [activeSourceBlockId, setActiveSourceBlockId] = useState<string | null>(null)
  const [visualLineHeights, setVisualLineHeights] = useState<number[]>([])
  const [activeLineNumber, setActiveLineNumber] = useState(1)
  const [isFocused, setIsFocused] = useState(false)

  const editorRef = useRef<HTMLDivElement>(null)
  const codeRef = useRef(code)
  codeRef.current = code

  const accessiblePrefixes = useAccessibleReferencePrefixes(blockId)
  const emitTagSelection = useTagSelection(blockId, subBlockId)
  const [languageValue] = useSubBlockValue<string>(blockId, 'language')
  const availableEnvVars = useAvailableEnvVarKeys(workspaceId)
  const blockType = useWorkflowStore(
    useCallback((state) => state.blocks?.[blockId]?.type, [blockId])
  )

  const effectiveLanguage =
    (languageValue as 'javascript' | 'python' | 'json' | 'shell') || language
  const isFunctionCode = blockType === 'function' && subBlockId === 'code'

  const trimmedCode = code.trim()
  const containsReferencePlaceholders =
    trimmedCode.includes('{{') ||
    trimmedCode.includes('}}') ||
    trimmedCode.includes('<') ||
    trimmedCode.includes('>')

  const shouldValidateJson = effectiveLanguage === 'json' && !containsReferencePlaceholders

  const isValidJson = useMemo(() => {
    if (!shouldValidateJson || !trimmedCode) {
      return true
    }
    try {
      JSON.parse(trimmedCode)
      return true
    } catch {
      return false
    }
  }, [shouldValidateJson, trimmedCode])

  const gutterWidthPx = useMemo(() => {
    const lineCount = code.split('\n').length
    return calculateGutterWidth(lineCount)
  }, [code])

  const dynamicPlaceholder = useMemo(() => {
    if (languageValue === CodeLanguage.Python) {
      return 'Write Python…'
    }
    if (languageValue === CodeLanguage.Shell) {
      return 'Write shell commands…'
    }
    return placeholder
  }, [languageValue, placeholder])

  const { recordChange, flushPending, startSession, undo, redo } = useCodeUndoRedo({
    blockId,
    subBlockId,
    value: code,
    enabled: isFunctionCode,
    isReadOnly: readOnly || disabled || isPreview,
  })

  const [storeValue, setStoreValue] = useSubBlockValue(blockId, subBlockId)

  const getDefaultValueString = () => {
    if (defaultValue === undefined || defaultValue === null) return ''
    if (typeof defaultValue === 'string') return defaultValue
    return JSON.stringify(defaultValue, null, 2)
  }

  const value = isPreview
    ? previewValue
    : propValue !== undefined
      ? propValue
      : readOnly && defaultValue !== undefined
        ? getDefaultValueString()
        : storeValue

  useEffect(() => {
    if (!onValidationChange) return

    const isValid = !shouldValidateJson || isValidJson

    if (isValid) {
      onValidationChange(true)
      return
    }

    const timeoutId = setTimeout(() => {
      onValidationChange(false)
    }, 150)

    return () => clearTimeout(timeoutId)
  }, [isValidJson, onValidationChange, shouldValidateJson])

  useEffect(() => {
    if (!editorRef.current) return

    const setReadOnly = () => {
      const textarea = editorRef.current?.querySelector('textarea')
      if (textarea) {
        textarea.readOnly = readOnly
      }
    }

    setReadOnly()

    const timeoutId = setTimeout(setReadOnly, 0)

    const observer = new MutationObserver(setReadOnly)
    if (editorRef.current) {
      observer.observe(editorRef.current, {
        childList: true,
        subtree: true,
      })
    }

    return () => {
      clearTimeout(timeoutId)
      observer.disconnect()
    }
  }, [readOnly])

  useEffect(() => {
    const valueString = value?.toString() ?? ''
    if (valueString !== code) {
      setCode(valueString)
    }
  }, [value, code])

  useEffect(() => {
    const textarea = editorRef.current?.querySelector('textarea')
    if (!textarea) return

    const updateActiveLineNumber = () => {
      const pos = textarea.selectionStart
      const textBeforeCursor = code.substring(0, pos)
      const lineNumber = textBeforeCursor.split('\n').length
      setActiveLineNumber(lineNumber)
    }

    updateActiveLineNumber()

    textarea.addEventListener('click', updateActiveLineNumber)
    textarea.addEventListener('keyup', updateActiveLineNumber)
    textarea.addEventListener('focus', updateActiveLineNumber)

    return () => {
      textarea.removeEventListener('click', updateActiveLineNumber)
      textarea.removeEventListener('keyup', updateActiveLineNumber)
      textarea.removeEventListener('focus', updateActiveLineNumber)
    }
  }, [code])

  useEffect(() => {
    if (!editorRef.current) return

    const calculateVisualLines = () => {
      const preElement = editorRef.current?.querySelector('pre')
      if (!preElement) return

      const lines = code.split('\n')
      const newVisualLineHeights: number[] = []

      const tempContainer = document.createElement('div')
      Object.assign(tempContainer.style, {
        position: 'absolute',
        visibility: 'hidden',
        height: 'auto',
        width: `${preElement.clientWidth}px`,
        fontFamily: window.getComputedStyle(preElement).fontFamily,
        fontSize: window.getComputedStyle(preElement).fontSize,
        lineHeight: `${LINE_HEIGHT_PX}px`,
        padding: '8px',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        boxSizing: 'border-box',
      })
      document.body.appendChild(tempContainer)

      lines.forEach((line: string) => {
        const lineDiv = document.createElement('div')

        if (line.includes('<') && line.includes('>')) {
          const parts = line.split(/(<[^>]+>)/g)
          parts.forEach((part: string) => {
            const span = document.createElement('span')
            span.textContent = part
            lineDiv.appendChild(span)
          })
        } else {
          lineDiv.textContent = line || ' '
        }

        tempContainer.appendChild(lineDiv)
        const actualHeight = lineDiv.getBoundingClientRect().height
        const lineUnits = Math.max(1, Math.ceil(actualHeight / LINE_HEIGHT_PX))
        newVisualLineHeights.push(lineUnits)
        tempContainer.removeChild(lineDiv)
      })

      document.body.removeChild(tempContainer)
      setVisualLineHeights(newVisualLineHeights)
    }

    const timeoutId = setTimeout(calculateVisualLines, 50)

    const resizeObserver = new ResizeObserver(calculateVisualLines)
    if (editorRef.current) {
      resizeObserver.observe(editorRef.current)
    }

    return () => {
      clearTimeout(timeoutId)
      resizeObserver.disconnect()
    }
  }, [code])

  /**
   * Handles drag-and-drop events for inserting reference tags into the code editor.
   * @param e - The drag event
   */
  const handleDrop = (e: React.DragEvent) => {
    if (isPreview || readOnly) return
    e.preventDefault()
    try {
      const data = JSON.parse(e.dataTransfer.getData('application/json'))
      if (data.type !== 'connectionBlock') return

      const textarea = editorRef.current?.querySelector('textarea')
      const dropPosition = textarea?.selectionStart ?? code.length
      const newValue = `${code.slice(0, dropPosition)}<${code.slice(dropPosition)}`

      setCode(newValue)
      setStoreValue(newValue)
      recordChange(newValue)
      const newCursorPosition = dropPosition + 1
      setCursorPosition(newCursorPosition)

      setTimeout(() => {
        if (textarea) {
          textarea.focus()
          textarea.selectionStart = newCursorPosition
          textarea.selectionEnd = newCursorPosition

          setShowTags(true)
          if (data.connectionData?.sourceBlockId) {
            setActiveSourceBlockId(data.connectionData.sourceBlockId)
          }
        }
      }, 0)
    } catch (error) {
      logger.error('Failed to parse drop data:', { error })
    }
  }

  /**
   * Handles selection of a tag from the tag dropdown.
   * @param newValue - The new code value with the selected tag inserted
   * @param newCursorPosition - The cursor position after the inserted tag
   */
  const handleTagSelect = (newValue: string, newCursorPosition: number) => {
    const textarea = editorRef.current?.querySelector('textarea') as HTMLTextAreaElement | null

    if (!isPreview && !readOnly) {
      setCode(newValue)
      emitTagSelection(newValue)
      recordChange(newValue)
      restoreCursorAfterInsertion(textarea, newCursorPosition)
    } else {
      setTimeout(() => textarea?.focus(), 0)
    }
    setShowTags(false)
    setActiveSourceBlockId(null)
  }

  /**
   * Handles selection of an environment variable from the dropdown.
   * @param newValue - The new code value with the selected env var inserted
   * @param newCursorPosition - The cursor position after the inserted env var
   */
  const handleEnvVarSelect = (newValue: string, newCursorPosition: number) => {
    const textarea = editorRef.current?.querySelector('textarea') as HTMLTextAreaElement | null

    if (!isPreview && !readOnly) {
      setCode(newValue)
      emitTagSelection(newValue)
      recordChange(newValue)
      restoreCursorAfterInsertion(textarea, newCursorPosition)
    } else {
      setTimeout(() => textarea?.focus(), 0)
    }
    setShowEnvVars(false)
  }

  /**
   * Determines whether a `<...>` segment should be highlighted as a reference.
   * @param part - The code segment to check
   * @returns True if the segment should be highlighted as a reference
   */
  const shouldHighlightReference = useCallback(
    (part: string): boolean => {
      if (!part.startsWith('<') || !part.endsWith('>')) {
        return false
      }

      if (!isLikelyReferenceSegment(part)) {
        return false
      }

      const split = splitReferenceSegment(part)
      if (!split) {
        return false
      }

      const reference = split.reference

      if (!accessiblePrefixes) {
        return true
      }

      const inner = reference.slice(1, -1)
      const [prefix] = inner.split('.')
      const normalizedPrefix = normalizeName(prefix)

      if (SYSTEM_REFERENCE_PREFIXES.has(normalizedPrefix)) {
        return true
      }

      return accessiblePrefixes.has(normalizedPrefix)
    },
    [accessiblePrefixes]
  )

  const shouldHighlightEnvVar = useMemo(
    () => createShouldHighlightEnvVar(availableEnvVars),
    [availableEnvVars]
  )
  const workflowSearchHighlight = getActiveWorkflowSearchHighlight({
    activeSearchTarget,
    subBlockId,
    valuePath: [],
  })

  const shouldMask = shouldMaskSecretValue({ password, isFocused })

  const highlightCode = useMemo(
    () =>
      createHighlightFunction(
        effectiveLanguage,
        shouldHighlightReference,
        shouldHighlightEnvVar,
        workflowSearchHighlight
      ),
    [effectiveLanguage, shouldHighlightReference, shouldHighlightEnvVar, workflowSearchHighlight]
  )

  const handleValueChange = useCallback(
    (newCode: string) => {
      if (!isPreview && !disabled && !readOnly) {
        setCode(newCode)
        setStoreValue(newCode)
        recordChange(newCode)

        const textarea = editorRef.current?.querySelector('textarea')
        if (textarea) {
          const pos = textarea.selectionStart
          setCursorPosition(pos)

          const tagTrigger = checkTagTrigger(newCode, pos)
          setShowTags(tagTrigger.show)
          if (!tagTrigger.show) {
            setActiveSourceBlockId(null)
          }

          const envVarTrigger = checkEnvVarTrigger(newCode, pos)
          setShowEnvVars(envVarTrigger.show)
          setSearchTerm(envVarTrigger.show ? envVarTrigger.searchTerm : '')
        }
      }
    },
    [isPreview, disabled, readOnly, recordChange, setStoreValue]
  )

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement | HTMLTextAreaElement>) => {
      if (e.key === 'Escape') {
        setShowTags(false)
        setShowEnvVars(false)
      }
      if (!isFunctionCode) return
      const isUndo = (e.key === 'z' || e.key === 'Z') && (e.metaKey || e.ctrlKey) && !e.shiftKey
      const isRedo =
        ((e.key === 'z' || e.key === 'Z') && (e.metaKey || e.ctrlKey) && e.shiftKey) ||
        (e.key === 'y' && (e.metaKey || e.ctrlKey))
      if (isUndo) {
        e.preventDefault()
        e.stopPropagation()
        undo()
        return
      }
      if (isRedo) {
        e.preventDefault()
        e.stopPropagation()
        redo()
      }
    },
    [isFunctionCode, redo, undo]
  )

  const handleEditorFocus = useCallback(() => {
    setIsFocused(true)
    startSession(codeRef.current)
    if (!isPreview && !disabled && !readOnly && codeRef.current.trim() === '') {
      setShowTags(true)
      setCursorPosition(0)
    }
  }, [disabled, isPreview, readOnly, startSession])

  const handleEditorBlur = useCallback(() => {
    setIsFocused(false)
    flushPending()
  }, [flushPending])

  /**
   * Renders the line numbers, aligned with wrapped visual lines and highlighting the active line.
   * @returns Array of React elements representing the line numbers
   */
  const renderLineNumbers = (): ReactElement[] => {
    const numbers: ReactElement[] = []
    let lineNumber = 1

    visualLineHeights.forEach((height: number) => {
      const isActive = lineNumber === activeLineNumber
      numbers.push(
        <div
          key={`${lineNumber}-0`}
          className={cn(
            'text-right text-xs leading-5.25 tabular-nums',
            isActive
              ? 'text-[var(--text-primary)] dark:text-[var(--code-foreground)]'
              : 'text-[var(--text-muted)] dark:text-[var(--code-line-number)]'
          )}
        >
          {lineNumber}
        </div>
      )
      for (let i = 1; i < height; i++) {
        numbers.push(
          <div
            key={`${lineNumber}-${i}`}
            className={cn('invisible text-right text-xs leading-5.25 tabular-nums')}
          >
            {lineNumber}
          </div>
        )
      }
      lineNumber++
    })

    if (numbers.length === 0) {
      numbers.push(
        <div
          key={'1-0'}
          className={cn(
            'text-right text-xs leading-5.25 tabular-nums',
            'text-[var(--text-muted)] dark:text-[var(--code-line-number)]'
          )}
        >
          1
        </div>
      )
    }

    return numbers
  }

  return (
    <>
      {showCopyButton && code && <CopyButton value={code} label='Copy code' />}
      <CodeEditor.Container onDragOver={(e) => e.preventDefault()} onDrop={handleDrop}>
        <CodeEditor.Gutter width={gutterWidthPx}>{renderLineNumbers()}</CodeEditor.Gutter>

        <CodeEditor.Content paddingLeft={`${gutterWidthPx}px`} editorRef={editorRef}>
          <CodeEditor.Placeholder gutterWidth={gutterWidthPx} show={code.length === 0}>
            {dynamicPlaceholder}
          </CodeEditor.Placeholder>

          <Editor
            value={code}
            onValueChange={handleValueChange}
            onKeyDown={handleKeyDown}
            onFocus={handleEditorFocus}
            onBlur={handleEditorBlur}
            highlight={shouldMask ? highlightMaskedCode : highlightCode}
            {...getCodeEditorProps({ isPreview, disabled })}
          />

          {showEnvVars && !readOnly && (
            <EnvVarDropdown
              visible={showEnvVars}
              onSelect={handleEnvVarSelect}
              searchTerm={searchTerm}
              inputValue={code}
              cursorPosition={cursorPosition}
              workspaceId={workspaceId}
              onClose={() => {
                setShowEnvVars(false)
                setSearchTerm('')
              }}
              inputRef={{
                current: editorRef.current?.querySelector('textarea') as HTMLTextAreaElement,
              }}
            />
          )}

          {showTags && !readOnly && (
            <TagDropdown
              visible={showTags}
              onSelect={handleTagSelect}
              blockId={blockId}
              activeSourceBlockId={activeSourceBlockId}
              inputValue={code}
              cursorPosition={cursorPosition}
              onClose={() => {
                setShowTags(false)
                setActiveSourceBlockId(null)
              }}
              inputRef={{
                current: editorRef.current?.querySelector('textarea') as HTMLTextAreaElement,
              }}
            />
          )}
        </CodeEditor.Content>
      </CodeEditor.Container>
    </>
  )
})
