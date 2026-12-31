import { useCallback, useRef, useState } from 'react'
import {
  Badge,
  Button,
  calculateGutterWidth,
  cn,
  Code,
  Combobox,
  type ComboboxOption,
  Expandable,
  ExpandableContent,
  getCodeEditorProps,
  handleKeyboardActivation,
  highlight,
  Input,
  Label,
  languages,
  Tooltip,
} from '@sim/emcn'
import { ArrowLeftRight, Plus, Trash } from '@sim/emcn/icons'
import Editor from 'react-simple-code-editor'
import {
  createDefaultInputFormatField,
  isFileFieldType,
  parseInputFormatFiles,
} from '@/lib/workflows/input-format'
import type { InputFormatFieldState } from '@/lib/workflows/input-format-schema'
import {
  FileUpload,
  type FileValueUpdate,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/file-upload/file-upload'
import { formatDisplayText } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/formatted-text'
import {
  controlValueToFiles,
  defaultFileFieldMode,
  filesToControlValue,
  serializeInputFormatFiles,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/starter/input-format-files'
import { TagDropdown } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/tag-dropdown/tag-dropdown'
import { getActiveWorkflowSearchHighlight } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/workflow-search-highlight'
import { useSubBlockInput } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/hooks/use-sub-block-input'
import { useSubBlockValue } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/hooks/use-sub-block-value'
import { useActiveSearchTarget } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/providers/active-search-target-provider'
import { useAccessibleReferencePrefixes } from '@/app/workspace/[workspaceId]/w/[workflowId]/hooks/use-accessible-reference-prefixes'
import { useSubBlockStore } from '@/stores/workflows/subblock/store'

type Field = Pick<InputFormatFieldState, 'id' | 'name'> &
  Partial<Omit<InputFormatFieldState, 'id' | 'name'>>

interface FieldFormatProps {
  blockId: string
  subBlockId: string
  isPreview?: boolean
  previewValue?: Field[] | null
  disabled?: boolean
  title?: string
  placeholder?: string
  showType?: boolean
  showValue?: boolean
  showDescription?: boolean
  valuePlaceholder?: string
  descriptionPlaceholder?: string
  config?: any
}

/**
 * Type options for field type selection
 */
const TYPE_OPTIONS: ComboboxOption[] = [
  { label: 'String', value: 'string' },
  { label: 'Number', value: 'number' },
  { label: 'Boolean', value: 'boolean' },
  { label: 'Object', value: 'object' },
  { label: 'Array', value: 'array' },
  { label: 'Files', value: 'file[]' },
]

/**
 * Boolean value options for Combobox
 */
const BOOLEAN_OPTIONS: ComboboxOption[] = [
  { label: 'true', value: 'true' },
  { label: 'false', value: 'false' },
]

/**
 * Validates and sanitizes field names by removing control characters and quotes
 */
const validateFieldName = (name: string): string => name.replace(/[\x00-\x1F"\\]/g, '').trim()

const jsonHighlight = (code: string): string => highlight(code, languages.json, 'json')

function FieldFormat({
  blockId,
  subBlockId,
  isPreview = false,
  previewValue,
  disabled = false,
  title = 'Field',
  placeholder = 'fieldName',
  showType = true,
  showValue = false,
  showDescription = false,
  valuePlaceholder = 'Enter default value',
  descriptionPlaceholder = 'Describe this field',
}: FieldFormatProps) {
  const activeSearchTarget = useActiveSearchTarget()
  const [storeValue, setStoreValue] = useSubBlockValue<Field[]>(blockId, subBlockId)
  const valueInputRefs = useRef<Record<string, HTMLInputElement | HTMLTextAreaElement>>({})
  const nameInputRefs = useRef<Record<string, HTMLInputElement>>({})
  const overlayRefs = useRef<Record<string, HTMLDivElement>>({})
  const nameOverlayRefs = useRef<Record<string, HTMLDivElement>>({})
  const descriptionInputRefs = useRef<Record<string, HTMLInputElement>>({})
  const descriptionOverlayRefs = useRef<Record<string, HTMLDivElement>>({})
  const accessiblePrefixes = useAccessibleReferencePrefixes(blockId)
  const [fileFieldModes, setFileFieldModes] = useState<Record<string, 'upload' | 'json'>>({})

  const inputController = useSubBlockInput({
    blockId,
    subBlockId,
    config: {
      id: subBlockId,
      type: 'input-format',
      connectionDroppable: true,
    },
    isPreview,
    disabled,
  })

  /**
   * Stable fallback field used while the store value is still empty (e.g. a
   * newly added block). Caching it in a ref keeps the field id constant across
   * renders, so the inputs don't remount on each keystroke and edits commit to
   * the same id instead of a freshly generated one.
   */
  const fallbackFieldRef = useRef<Field | null>(null)
  const fallbackField = (fallbackFieldRef.current ??= createDefaultInputFormatField())

  const value = isPreview ? previewValue : storeValue
  const fields: Field[] = Array.isArray(value) && value.length > 0 ? value : [fallbackField]
  const isReadOnly = isPreview || disabled

  const renderFieldLabel = (label: string) => <Label>{label}</Label>

  /**
   * Resolves the current editor mode for a file field. The uploader is only
   * offered when it can represent the stored value losslessly (empty or all
   * run-ready); mixed/legacy values force JSON mode so the uploader can't drop
   * entries it cannot show on save.
   */
  const getFileFieldMode = (field: Field): { mode: 'upload' | 'json'; canUseUploader: boolean } => {
    const canUseUploader = defaultFileFieldMode(field.value) === 'upload'
    return {
      mode: canUseUploader ? (fileFieldModes[field.id] ?? 'upload') : 'json',
      canUseUploader,
    }
  }

  /**
   * Renders the ⇄ toggle that switches a file field between the uploader and the
   * raw JSON editor. Matches the canonical sub-block mode toggle. Hidden when the
   * value can't be safely represented by the uploader.
   */
  const renderFileModeToggle = (field: Field) => {
    const { mode, canUseUploader } = getFileFieldMode(field)
    if (!canUseUploader) return null
    const label = mode === 'upload' ? 'Switch to JSON' : 'Switch to file uploader'
    return (
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <button
            type='button'
            className='flex size-[12px] shrink-0 items-center justify-center bg-transparent p-0 disabled:cursor-not-allowed disabled:opacity-50'
            onClick={() =>
              setFileFieldModes((prev) => ({
                ...prev,
                [field.id]: mode === 'upload' ? 'json' : 'upload',
              }))
            }
            disabled={isReadOnly}
            aria-label={label}
          >
            <ArrowLeftRight
              className={cn(
                'h-[12px]! w-[12px]!',
                mode === 'json' ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'
              )}
            />
          </button>
        </Tooltip.Trigger>
        <Tooltip.Content side='top'>
          <p>{label}</p>
        </Tooltip.Content>
      </Tooltip.Root>
    )
  }

  /**
   * Adds a new field to the list
   */
  const addField = () => {
    if (isReadOnly) return
    setStoreValue([...fields, createDefaultInputFormatField()])
  }

  /**
   * Removes a field by ID, or clears it if it's the last field
   */
  const removeField = (id: string) => {
    if (isReadOnly) return

    if (fields.length === 1) {
      setStoreValue([createDefaultInputFormatField()])
      return
    }

    setStoreValue(fields.filter((field) => field.id !== id))
  }

  /**
   * Mirrors the rendered fields (store value or stable fallback) so updateField
   * always commits against the same ids the UI is currently showing.
   */
  const fieldsRef = useRef(fields)
  fieldsRef.current = fields

  const isReadOnlyRef = useRef(isReadOnly)
  isReadOnlyRef.current = isReadOnly

  const setStoreValueRef = useRef(setStoreValue)
  setStoreValueRef.current = setStoreValue

  const updateField = useCallback(
    (id: string, fieldKey: keyof Field, fieldValue: Field[keyof Field]) => {
      if (isReadOnlyRef.current) return

      const updatedValue =
        fieldKey === 'name' && typeof fieldValue === 'string'
          ? validateFieldName(fieldValue)
          : fieldValue

      setStoreValueRef.current(
        fieldsRef.current.map((f) => (f.id === id ? { ...f, [fieldKey]: updatedValue } : f))
      )
    },
    []
  )

  const getFileFieldModeRef = useRef(getFileFieldMode)
  getFileFieldModeRef.current = getFileFieldMode

  /**
   * Writes a file field from the stored fields rather than `fieldsRef`, which stops tracking
   * edits once this editor unmounts and an upload can finish after that. Returns false, writing
   * nothing, when the field no longer holds uploads: the value may be JSON typed meanwhile.
   */
  const updateFieldFiles = (id: string, update: FileValueUpdate): boolean => {
    if (isReadOnlyRef.current) return false

    const stored = useSubBlockStore.getState().getValue(blockId, subBlockId)
    const current: Field[] = Array.isArray(stored) && stored.length > 0 ? stored : fieldsRef.current
    const field = current.find((candidate) => candidate.id === id)
    if (
      !field ||
      !isFileFieldType(field.type) ||
      getFileFieldModeRef.current(field).mode !== 'upload'
    ) {
      return false
    }

    const files = parseInputFormatFiles(field.value)
    const updated = update(filesToControlValue(files))
    if (updated === undefined) return false
    const value = serializeInputFormatFiles(controlValueToFiles(updated, files))
    setStoreValueRef.current(current.map((f) => (f.id === id ? { ...f, value } : f)))
    return true
  }

  const editorValueChangeHandlersRef = useRef<Record<string, (newValue: string) => void>>({})

  const getEditorValueChangeHandler = useCallback(
    (fieldId: string): ((newValue: string) => void) => {
      if (!editorValueChangeHandlersRef.current[fieldId]) {
        editorValueChangeHandlersRef.current[fieldId] = (newValue: string) => {
          updateField(fieldId, 'value', newValue)
        }
      }
      return editorValueChangeHandlersRef.current[fieldId]
    },
    [updateField]
  )

  /**
   * Toggles the collapsed state of a field
   */
  const toggleCollapse = (id: string) => {
    if (isReadOnly) return
    setStoreValue(fields.map((f) => (f.id === id ? { ...f, collapsed: !f.collapsed } : f)))
  }

  /**
   * Syncs scroll position between input and overlay for text highlighting
   */
  const syncOverlayScroll = (fieldId: string, scrollLeft: number) => {
    const overlay = overlayRefs.current[fieldId]
    if (overlay) overlay.scrollLeft = scrollLeft
  }

  /**
   * Syncs scroll position between name input and overlay for text highlighting
   */
  const syncNameOverlayScroll = (fieldId: string, scrollLeft: number) => {
    const overlay = nameOverlayRefs.current[fieldId]
    if (overlay) overlay.scrollLeft = scrollLeft
  }

  /**
   * Syncs scroll position between description input and overlay for text highlighting
   */
  const syncDescriptionOverlayScroll = (fieldId: string, scrollLeft: number) => {
    const overlay = descriptionOverlayRefs.current[fieldId]
    if (overlay) overlay.scrollLeft = scrollLeft
  }

  /**
   * Generates a unique field key for name inputs to avoid collision with value inputs
   */
  const getNameFieldKey = (fieldId: string) => `name-${fieldId}`

  /**
   * Renders the name input field with tag dropdown support
   */
  const renderNameInput = (field: Field) => {
    const nameFieldKey = getNameFieldKey(field.id)
    const fieldValue = field.name ?? ''
    const fieldIndex = fields.findIndex((candidate) => candidate.id === field.id)
    const workflowSearchHighlight = getActiveWorkflowSearchHighlight({
      activeSearchTarget,
      blockId,
      subBlockId,
      valuePath: [fieldIndex, 'name'],
    })
    const fieldState = inputController.fieldHelpers.getFieldState(nameFieldKey)
    const handlers = inputController.fieldHelpers.createFieldHandlers(
      nameFieldKey,
      fieldValue,
      (newValue) => updateField(field.id, 'name', newValue)
    )
    const tagSelectHandler = inputController.fieldHelpers.createTagSelectHandler(
      nameFieldKey,
      (newValue) => updateField(field.id, 'name', newValue)
    )

    const inputClassName = cn('[letter-spacing:inherit] text-transparent caret-foreground')

    return (
      <>
        <Input
          ref={(el) => {
            if (el) nameInputRefs.current[field.id] = el
          }}
          name='name'
          value={fieldValue}
          onChange={handlers.onChange}
          onKeyDown={handlers.onKeyDown}
          onDrop={handlers.onDrop}
          onDragOver={handlers.onDragOver}
          onFocus={handlers.onFocus}
          onScroll={(e) => syncNameOverlayScroll(field.id, e.currentTarget.scrollLeft)}
          onPaste={() =>
            setTimeout(() => {
              const input = nameInputRefs.current[field.id]
              input && syncNameOverlayScroll(field.id, input.scrollLeft)
            }, 0)
          }
          placeholder={placeholder}
          disabled={isReadOnly}
          autoComplete='off'
          className={cn('allow-scroll w-full overflow-x-auto overflow-y-hidden', inputClassName)}
        />
        <div
          ref={(el) => {
            if (el) nameOverlayRefs.current[field.id] = el
          }}
          className={cn(
            'absolute inset-0 flex items-center overflow-x-auto bg-transparent px-2 py-1.5 font-sans text-sm',
            !isReadOnly && 'pointer-events-none'
          )}
          style={{ scrollbarWidth: 'none' }}
        >
          <div
            className='w-full whitespace-pre'
            style={{ scrollbarWidth: 'none', minWidth: 'fit-content' }}
          >
            {formatDisplayText(
              fieldValue,
              accessiblePrefixes
                ? { accessiblePrefixes, workflowSearchHighlight }
                : { highlightAll: true, workflowSearchHighlight }
            )}
          </div>
        </div>
        {fieldState.showTags && (
          <TagDropdown
            visible={fieldState.showTags}
            onSelect={tagSelectHandler}
            blockId={blockId}
            activeSourceBlockId={fieldState.activeSourceBlockId}
            inputValue={fieldValue}
            cursorPosition={fieldState.cursorPosition}
            onClose={() => inputController.fieldHelpers.hideFieldDropdowns(nameFieldKey)}
            inputRef={{ current: nameInputRefs.current[field.id] || null }}
          />
        )}
      </>
    )
  }

  /**
   * Renders the field header with name, type badge, and action buttons
   */
  const renderFieldHeader = (field: Field, index: number) => (
    <div
      role='group'
      aria-label={`${title} ${index + 1}`}
      className='flex cursor-pointer items-center justify-between rounded-t-[3px] bg-[var(--surface-4)] px-2.5 py-[5px]'
      onClick={() => toggleCollapse(field.id)}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        handleKeyboardActivation(event, () => toggleCollapse(field.id))
      }}
    >
      <div className='flex min-w-0 flex-1 items-center gap-2'>
        <span className='block truncate text-sm text-[var(--text-tertiary)]'>
          {field.name || `${title} ${index + 1}`}
        </span>
        {field.name && showType && (
          <Badge variant='type' size='sm'>
            {field.type}
          </Badge>
        )}
      </div>
      <div
        role='presentation'
        className='flex items-center gap-2 pl-2'
        onClick={(e) => e.stopPropagation()}
      >
        <Button variant='ghost' onClick={addField} disabled={isReadOnly} className='h-auto p-0'>
          <Plus className='size-[14px]' />
          <span className='sr-only'>Add {title.toLowerCase()}</span>
        </Button>
        <Button
          variant='ghost'
          onClick={() => removeField(field.id)}
          disabled={isReadOnly}
          className='h-auto p-0 text-[var(--text-error)] hover-hover:text-[var(--text-error)] hover-hover:opacity-90'
        >
          <Trash className='size-[14px]' />
          <span className='sr-only'>Delete field</span>
        </Button>
      </div>
    </div>
  )

  /**
   * Renders the value input field based on the field type
   */
  const renderValueInput = (field: Field) => {
    if (field.type === 'boolean') {
      return (
        <Combobox
          options={BOOLEAN_OPTIONS}
          value={field.value ?? ''}
          onChange={(v) => !isReadOnly && updateField(field.id, 'value', v)}
          placeholder='Select value'
          disabled={isReadOnly}
        />
      )
    }

    const fieldValue = field.value ?? ''
    const fieldIndex = fields.findIndex((candidate) => candidate.id === field.id)
    const workflowSearchHighlight = getActiveWorkflowSearchHighlight({
      activeSearchTarget,
      blockId,
      subBlockId,
      valuePath: [fieldIndex, 'value'],
    })
    const fieldState = inputController.fieldHelpers.getFieldState(field.id)
    const handlers = inputController.fieldHelpers.createFieldHandlers(
      field.id,
      fieldValue,
      (newValue) => updateField(field.id, 'value', newValue)
    )
    const tagSelectHandler = inputController.fieldHelpers.createTagSelectHandler(
      field.id,
      (newValue) => updateField(field.id, 'value', newValue)
    )

    const inputClassName = cn('[letter-spacing:inherit] text-transparent caret-foreground')

    const tagDropdown = fieldState.showTags && (
      <TagDropdown
        visible={fieldState.showTags}
        onSelect={tagSelectHandler}
        blockId={blockId}
        activeSourceBlockId={fieldState.activeSourceBlockId}
        inputValue={fieldValue}
        cursorPosition={fieldState.cursorPosition}
        onClose={() => inputController.fieldHelpers.hideFieldDropdowns(field.id)}
        inputRef={{ current: valueInputRefs.current[field.id] || null }}
      />
    )

    if (field.type === 'object') {
      const lineCount = fieldValue.split('\n').length
      const gutterWidth = calculateGutterWidth(lineCount)

      const renderLineNumbers = () => {
        return Array.from({ length: lineCount }, (_, i) => (
          <div
            key={i}
            className='font-mono text-xs text-[var(--text-muted)]'
            style={{ height: `${21}px`, lineHeight: `${21}px` }}
          >
            {i + 1}
          </div>
        ))
      }

      return (
        <Code.Container className='min-h-[120px]'>
          <Code.Gutter width={gutterWidth}>{renderLineNumbers()}</Code.Gutter>
          <Code.Content paddingLeft={`${gutterWidth}px`}>
            <Code.Placeholder gutterWidth={gutterWidth} show={fieldValue.length === 0}>
              {'{\n  "key": "value"\n}'}
            </Code.Placeholder>
            <Editor
              value={fieldValue}
              onValueChange={getEditorValueChangeHandler(field.id)}
              highlight={jsonHighlight}
              disabled={isReadOnly}
              {...getCodeEditorProps({ disabled: isReadOnly })}
            />
          </Code.Content>
        </Code.Container>
      )
    }

    if (field.type === 'array') {
      const lineCount = fieldValue.split('\n').length
      const gutterWidth = calculateGutterWidth(lineCount)

      const renderLineNumbers = () => {
        return Array.from({ length: lineCount }, (_, i) => (
          <div
            key={i}
            className='font-mono text-xs text-[var(--text-muted)]'
            style={{ height: `${21}px`, lineHeight: `${21}px` }}
          >
            {i + 1}
          </div>
        ))
      }

      return (
        <Code.Container className='min-h-[120px]'>
          <Code.Gutter width={gutterWidth}>{renderLineNumbers()}</Code.Gutter>
          <Code.Content paddingLeft={`${gutterWidth}px`}>
            <Code.Placeholder gutterWidth={gutterWidth} show={fieldValue.length === 0}>
              {'[\n  1, 2, 3\n]'}
            </Code.Placeholder>
            <Editor
              value={fieldValue}
              onValueChange={getEditorValueChangeHandler(field.id)}
              highlight={jsonHighlight}
              disabled={isReadOnly}
              {...getCodeEditorProps({ disabled: isReadOnly })}
            />
          </Code.Content>
        </Code.Container>
      )
    }

    if (isFileFieldType(field.type)) {
      // The mode toggle lives on the "Value" label row (see the field header);
      // this only renders the active control. Mode derivation is shared via
      // getFileFieldMode so the two stay in sync.
      const { mode } = getFileFieldMode(field)

      if (mode === 'upload') {
        return (
          <FileUpload
            blockId={blockId}
            subBlockId={subBlockId}
            multiple
            disabled={isReadOnly}
            value={filesToControlValue(parseInputFormatFiles(field.value))}
            onValueChange={(update) => updateFieldFiles(field.id, update)}
          />
        )
      }

      const lineCount = fieldValue.split('\n').length
      const gutterWidth = calculateGutterWidth(lineCount)
      const renderLineNumbers = () =>
        Array.from({ length: lineCount }, (_, i) => (
          <div
            key={i}
            className='font-mono text-xs text-[var(--text-muted)]'
            style={{ height: `${21}px`, lineHeight: `${21}px` }}
          >
            {i + 1}
          </div>
        ))

      return (
        <Code.Container className='min-h-[120px]'>
          <Code.Gutter width={gutterWidth}>{renderLineNumbers()}</Code.Gutter>
          <Code.Content paddingLeft={`${gutterWidth}px`}>
            <Code.Placeholder gutterWidth={gutterWidth} show={fieldValue.length === 0}>
              {
                '[\n  {\n    "data": "<base64>",\n    "type": "file",\n    "name": "document.pdf",\n    "mime": "application/pdf"\n  }\n]'
              }
            </Code.Placeholder>
            <Editor
              value={fieldValue}
              onValueChange={getEditorValueChangeHandler(field.id)}
              highlight={jsonHighlight}
              disabled={isReadOnly}
              {...getCodeEditorProps({ disabled: isReadOnly })}
            />
          </Code.Content>
        </Code.Container>
      )
    }

    return (
      <>
        <Input
          ref={(el) => {
            if (el) valueInputRefs.current[field.id] = el
          }}
          name='value'
          value={fieldValue}
          onChange={handlers.onChange}
          onKeyDown={handlers.onKeyDown}
          onDrop={handlers.onDrop}
          onDragOver={handlers.onDragOver}
          onFocus={handlers.onFocus}
          onScroll={(e) => syncOverlayScroll(field.id, e.currentTarget.scrollLeft)}
          onPaste={() =>
            setTimeout(() => {
              const input = valueInputRefs.current[field.id] as HTMLInputElement | undefined
              input && syncOverlayScroll(field.id, input.scrollLeft)
            }, 0)
          }
          placeholder={valuePlaceholder}
          disabled={isReadOnly}
          autoComplete='off'
          className={cn('allow-scroll w-full overflow-x-auto overflow-y-hidden', inputClassName)}
        />
        <div
          ref={(el) => {
            if (el) overlayRefs.current[field.id] = el
          }}
          className={cn(
            'absolute inset-0 flex items-center overflow-x-auto bg-transparent px-2 py-1.5 font-sans text-sm',
            !isReadOnly && 'pointer-events-none'
          )}
          style={{ scrollbarWidth: 'none' }}
        >
          <div
            className='w-full whitespace-pre'
            style={{ scrollbarWidth: 'none', minWidth: 'fit-content' }}
          >
            {formatDisplayText(
              fieldValue,
              accessiblePrefixes
                ? { accessiblePrefixes, workflowSearchHighlight }
                : { highlightAll: true, workflowSearchHighlight }
            )}
          </div>
        </div>
        {tagDropdown}
      </>
    )
  }

  return (
    <div className='space-y-2'>
      {fields.map((field, index) => (
        <div
          key={field.id}
          data-field-id={field.id}
          className='overflow-hidden rounded-sm border border-[var(--border-1)]'
        >
          {renderFieldHeader(field, index)}

          <Expandable expanded={!field.collapsed}>
            <ExpandableContent>
              <div className='flex flex-col gap-2 rounded-b-[4px] border-t border-[var(--border-1)] bg-[var(--surface-2)] px-2.5 pt-1.5 pb-2.5'>
                <div className='flex flex-col gap-1.5'>
                  {renderFieldLabel('Name')}
                  <div className='relative'>{renderNameInput(field)}</div>
                </div>

                {showType && (
                  <div className='flex flex-col gap-1.5'>
                    {renderFieldLabel('Type')}
                    <Combobox
                      options={TYPE_OPTIONS}
                      value={field.type}
                      onChange={(value) => updateField(field.id, 'type', value)}
                      disabled={isReadOnly}
                    />
                  </div>
                )}

                {showDescription && (
                  <div className='flex flex-col gap-1.5'>
                    {renderFieldLabel('Description')}
                    <div className='relative'>
                      <Input
                        ref={(el) => {
                          if (el) descriptionInputRefs.current[field.id] = el
                        }}
                        value={field.description ?? ''}
                        onChange={(e) => updateField(field.id, 'description', e.target.value)}
                        onScroll={(e) =>
                          syncDescriptionOverlayScroll(field.id, e.currentTarget.scrollLeft)
                        }
                        onPaste={() =>
                          setTimeout(() => {
                            const input = descriptionInputRefs.current[field.id]
                            input && syncDescriptionOverlayScroll(field.id, input.scrollLeft)
                          }, 0)
                        }
                        placeholder={descriptionPlaceholder}
                        disabled={isReadOnly}
                        autoComplete='off'
                        className='allow-scroll w-full overflow-x-auto overflow-y-hidden [letter-spacing:inherit] text-transparent caret-foreground placeholder:text-muted-foreground/50'
                      />
                      <div
                        ref={(el) => {
                          if (el) descriptionOverlayRefs.current[field.id] = el
                        }}
                        style={{ scrollbarWidth: 'none' }}
                        className={cn(
                          'pointer-events-none absolute inset-0 flex items-center overflow-x-auto bg-transparent px-2 py-1.5 font-sans text-sm',
                          isReadOnly && 'opacity-50'
                        )}
                      >
                        <span className='w-full whitespace-pre' style={{ minWidth: 'fit-content' }}>
                          {formatDisplayText(
                            field.description ?? '',
                            accessiblePrefixes
                              ? {
                                  accessiblePrefixes,
                                  workflowSearchHighlight: getActiveWorkflowSearchHighlight({
                                    activeSearchTarget,
                                    blockId,
                                    subBlockId,
                                    valuePath: [index, 'description'],
                                  }),
                                }
                              : {
                                  highlightAll: true,
                                  workflowSearchHighlight: getActiveWorkflowSearchHighlight({
                                    activeSearchTarget,
                                    blockId,
                                    subBlockId,
                                    valuePath: [index, 'description'],
                                  }),
                                }
                          )}
                        </span>
                      </div>
                    </div>
                  </div>
                )}

                {showValue && (
                  <div className='flex flex-col gap-1.5'>
                    {isFileFieldType(field.type) ? (
                      <div className='flex items-center justify-between'>
                        {renderFieldLabel('Value')}
                        {renderFileModeToggle(field)}
                      </div>
                    ) : (
                      renderFieldLabel('Value')
                    )}
                    <div className='relative'>{renderValueInput(field)}</div>
                  </div>
                )}
              </div>
            </ExpandableContent>
          </Expandable>
        </div>
      ))}
    </div>
  )
}

export function InputFormat(
  props: Omit<FieldFormatProps, 'title' | 'placeholder' | 'showDescription'>
) {
  return <FieldFormat {...props} title='Input' placeholder='firstName' showDescription={true} />
}

export function ResponseFormat(
  props: Omit<
    FieldFormatProps,
    'title' | 'placeholder' | 'showType' | 'showValue' | 'valuePlaceholder'
  >
) {
  return (
    <FieldFormat
      {...props}
      title='Field'
      placeholder='output'
      showType={false}
      showValue={true}
      valuePlaceholder='Enter return value'
    />
  )
}
