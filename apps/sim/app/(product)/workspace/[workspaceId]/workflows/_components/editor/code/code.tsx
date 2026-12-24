'use client'

import {
  type DragEvent,
  type KeyboardEvent,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { CopyButton } from '@sim/emcn/button/copy-button'
import { EnvVarDropdown } from '@/app/(product)/_components/env-var-dropdown/env-var-dropdown'
import { CodeField } from '@/app/(product)/_components/workspace/code-field/code-field'
import type { CodeFieldLanguage } from '@/app/(product)/_components/workspace/code-field/highlight'
import { checkEnvVarTrigger } from '@/app/(product)/_lib/data/credentials'
import {
  CodeLanguage,
  checkTagTrigger,
  createShouldHighlightEnvVar,
  getBlock,
  isAccessibleCodeReference,
  useAccessibleReferencePrefixes,
  useAvailableEnvVarKeys,
  useCodeUndoRedo,
  useSubBlockValue,
  useTagSelection,
  useWorkflowScope,
  useWorkflowStore,
} from '@/app/(product)/_lib/data/workflow-editor'
import { placeCaret, readConnectionDrop } from '@/app/(product)/_lib/data/workflow-editor/code'
import { useActiveSearchTarget } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/editor/active-search-target/active-search-target'
import styles from '@/app/(product)/workspace/[workspaceId]/workflows/_components/editor/code/code.module.css'
import {
  highlightCode,
  highlightMaskedCode,
} from '@/app/(product)/workspace/[workspaceId]/workflows/_components/editor/formatted-text/code-highlight'
import { shouldMaskSecretValue } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/editor/formatted-text/password-mask'
import { getActiveWorkflowSearchHighlight } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/editor/formatted-text/search-highlight'
import { TagDropdown } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/editor/tag-dropdown/tag-dropdown'

/** How long JSON must stay invalid before the label row marks it, so typing never flickers it. */
const INVALID_JSON_SETTLE_MS = 150

const CODE_LANGUAGES: readonly CodeFieldLanguage[] = ['javascript', 'json', 'python', 'shell']

function isCodeLanguage(value: unknown): value is CodeFieldLanguage {
  return typeof value === 'string' && (CODE_LANGUAGES as readonly string[]).includes(value)
}

/** The value's text, as the editor shows any stored value. */
function textOf(value: unknown): string {
  if (value === null || value === undefined) return ''
  return typeof value === 'string' ? value : String(value)
}

/** A read-only field's default: text as written, anything structured as indented JSON. */
function defaultText(defaultValue: unknown): string {
  if (defaultValue === undefined || defaultValue === null) return ''
  if (typeof defaultValue === 'string') return defaultValue
  return JSON.stringify(defaultValue, null, 2)
}

interface CodeProps {
  blockId: string
  subBlockId: string
  placeholder?: string
  /** Conceal the value except while the editor is focused. */
  password?: boolean
  language?: CodeFieldLanguage
  /** A value the block computes from its other fields; the field shows it instead of its own. */
  value?: string
  isPreview?: boolean
  previewValue?: unknown
  disabled?: boolean
  readOnly?: boolean
  /** Accepted for the block config's sake; the field does not collapse. */
  collapsible?: boolean
  /** Accepted for the block config's sake; the field does not collapse. */
  defaultCollapsed?: boolean
  /** What a read-only field shows; structured values show as indented JSON. */
  defaultValue?: unknown
  showCopyButton?: boolean
  /** Reports whether a JSON field parses, for the label row's validity mark. */
  onValidationChange?: (isValid: boolean) => void
}

/**
 * A code sub-block: Prism highlighting in the block's language (a Function block's `language`
 * field wins over the config), `<block.output>` references and `{{SECRET}}` names in the reference
 * color, line numbers that follow wrapping, JSON validity, the `<` and `{{` pickers at the caret,
 * dropped connections, password masking, copy, and the Function block's own undo history.
 */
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
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  const accessiblePrefixes = useAccessibleReferencePrefixes(blockId)
  const emitTagSelection = useTagSelection(blockId, subBlockId)
  const [languageValue] = useSubBlockValue<unknown>(blockId, 'language')
  const availableEnvVars = useAvailableEnvVarKeys(workspaceId)
  const blockType = useWorkflowStore(
    useCallback((state) => state.blocks?.[blockId]?.type, [blockId])
  )

  const [showTags, setShowTags] = useState(false)
  const [showEnvVars, setShowEnvVars] = useState(false)
  const [searchTerm, setSearchTerm] = useState('')
  const [cursorPosition, setCursorPosition] = useState(0)
  const [activeSourceBlockId, setActiveSourceBlockId] = useState<string | null>(null)
  const [isFocused, setIsFocused] = useState(false)

  const effectiveLanguage = isCodeLanguage(languageValue) ? languageValue : language
  const isFunctionCode = blockType === 'function' && subBlockId === 'code'

  const [storeValue, setStoreValue] = useSubBlockValue<unknown>(blockId, subBlockId)
  const value = isPreview
    ? previewValue
    : propValue !== undefined
      ? propValue
      : readOnly && defaultValue !== undefined
        ? defaultText(defaultValue)
        : storeValue
  const code = textOf(value)

  const { recordChange, flushPending, startSession, undo, redo } = useCodeUndoRedo({
    blockId,
    subBlockId,
    value: code,
    enabled: isFunctionCode,
    isReadOnly: readOnly || disabled || isPreview,
  })

  const trimmedCode = code.trim()
  const containsReferencePlaceholders =
    trimmedCode.includes('{{') ||
    trimmedCode.includes('}}') ||
    trimmedCode.includes('<') ||
    trimmedCode.includes('>')
  const shouldValidateJson = effectiveLanguage === 'json' && !containsReferencePlaceholders
  const isValidJson = useMemo(() => {
    if (!shouldValidateJson || !trimmedCode) return true
    try {
      JSON.parse(trimmedCode)
      return true
    } catch {
      return false
    }
  }, [shouldValidateJson, trimmedCode])

  useEffect(() => {
    if (!onValidationChange) return
    if (!shouldValidateJson || isValidJson) {
      onValidationChange(true)
      return
    }
    const timer = setTimeout(() => onValidationChange(false), INVALID_JSON_SETTLE_MS)
    return () => clearTimeout(timer)
  }, [isValidJson, onValidationChange, shouldValidateJson])

  const handleValueChange = (newCode: string) => {
    if (isPreview || disabled || readOnly) return
    setStoreValue(newCode)
    recordChange(newCode)
    const textarea = textareaRef.current
    if (!textarea) return
    const position = textarea.selectionStart
    setCursorPosition(position)
    const tagTrigger = checkTagTrigger(newCode, position)
    setShowTags(tagTrigger.show)
    if (!tagTrigger.show) setActiveSourceBlockId(null)
    const envVarTrigger = checkEnvVarTrigger(newCode, position)
    setShowEnvVars(envVarTrigger.show)
    setSearchTerm(envVarTrigger.show ? envVarTrigger.searchTerm : '')
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement | HTMLTextAreaElement>) => {
    if (event.key === 'Escape') {
      setShowTags(false)
      setShowEnvVars(false)
    }
    if (!isFunctionCode) return
    const modifier = event.metaKey || event.ctrlKey
    const isZ = event.key === 'z' || event.key === 'Z'
    const isUndo = isZ && modifier && !event.shiftKey
    const isRedo = (isZ && modifier && event.shiftKey) || (event.key === 'y' && modifier)
    if (isUndo) {
      event.preventDefault()
      event.stopPropagation()
      undo()
      return
    }
    if (isRedo) {
      event.preventDefault()
      event.stopPropagation()
      redo()
    }
  }

  const handleFocus = () => {
    setIsFocused(true)
    startSession(code)
    if (!isPreview && !disabled && !readOnly && trimmedCode === '') {
      setShowTags(true)
      setCursorPosition(0)
    }
  }

  const handleBlur = () => {
    setIsFocused(false)
    flushPending()
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    const drop = readConnectionDrop(event.dataTransfer)
    if (!drop) return
    const textarea = textareaRef.current
    const dropPosition = textarea?.selectionStart ?? code.length
    const newValue = `${code.slice(0, dropPosition)}<${code.slice(dropPosition)}`
    setStoreValue(newValue)
    recordChange(newValue)
    const caret = dropPosition + 1
    setCursorPosition(caret)
    setShowTags(true)
    if (drop.sourceBlockId) setActiveSourceBlockId(drop.sourceBlockId)
    placeCaret(textarea, caret)
  }

  const handleTagSelect = (newValue: string, newCursorPosition: number) => {
    const textarea = textareaRef.current
    if (!isPreview && !readOnly) {
      emitTagSelection(newValue)
      recordChange(newValue)
      placeCaret(textarea, newCursorPosition)
    } else {
      setTimeout(() => textarea?.focus())
    }
    setShowTags(false)
    setActiveSourceBlockId(null)
  }

  const handleEnvVarSelect = (newValue: string, newCursorPosition: number) => {
    const textarea = textareaRef.current
    if (!isPreview && !readOnly) {
      emitTagSelection(newValue)
      recordChange(newValue)
      placeCaret(textarea, newCursorPosition)
    } else {
      setTimeout(() => textarea?.focus())
    }
    setShowEnvVars(false)
  }

  const isEnvVar = useMemo(() => createShouldHighlightEnvVar(availableEnvVars), [availableEnvVars])
  const search = getActiveWorkflowSearchHighlight({
    activeSearchTarget,
    blockId,
    subBlockId,
    valuePath: [],
  })
  const shouldMask = shouldMaskSecretValue({ password, isFocused })
  const highlight = shouldMask
    ? highlightMaskedCode
    : (source: string) =>
        highlightCode(source, effectiveLanguage, {
          isReference: (part) => isAccessibleCodeReference(part, accessiblePrefixes),
          isEnvVar,
          search,
        })

  const fieldPlaceholder =
    languageValue === CodeLanguage.Python
      ? 'Write Python…'
      : languageValue === CodeLanguage.Shell
        ? 'Write shell commands…'
        : placeholder
  const label =
    (blockType && getBlock(blockType)?.subBlocks.find((sub) => sub.id === subBlockId)?.title) ||
    'Code'
  const acceptsDrop = !isPreview && !readOnly && !disabled

  return (
    <div className={styles.code}>
      <CodeField
        value={code}
        onValueChange={handleValueChange}
        highlight={highlight}
        label={label}
        placeholder={fieldPlaceholder}
        disabled={isPreview || disabled}
        readOnly={readOnly}
        textareaRef={textareaRef}
        onKeyDown={handleKeyDown}
        onFocus={handleFocus}
        onBlur={handleBlur}
        onDrop={acceptsDrop ? handleDrop : undefined}
        actions={showCopyButton && code ? <CopyButton label='Copy code' text={code} /> : undefined}
      >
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
            inputRef={textareaRef}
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
            inputRef={textareaRef}
          />
        )}
      </CodeField>
    </div>
  )
})
