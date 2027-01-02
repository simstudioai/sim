'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Badge,
  Button,
  calculateGutterWidth,
  cn,
  Code,
  CollapsibleCardBody,
  CollapsibleCardHeader,
  CollapsibleCardRoot,
  Combobox,
  type ComboboxOption,
  EmptyLine,
  FieldError,
  getCodeEditorProps,
  Input,
  isImeKeyEvent,
  Label,
} from '@sim/emcn'
import { Plus, Trash, X } from '@sim/emcn/icons'
import { highlight, languages } from '@sim/emcn/prism'
import Editor from 'react-simple-code-editor'
import { useShallow } from 'zustand/react/shallow'
import { validateName } from '@/lib/core/utils/validation'
import {
  closeFloatingPanelOnEscape,
  FLOATING_PANEL_CLASS,
  FLOATING_PANEL_SHEET_CLASS,
  useFloatBoundarySync,
  useFloatDrag,
  useFloatLayout,
  useFloatResize,
  usePreventZoom,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/hooks'
import { useCollaborativeWorkflow } from '@/hooks/use-collaborative-workflow'
import {
  getVariablesPosition,
  MAX_VARIABLES_HEIGHT,
  MAX_VARIABLES_WIDTH,
  MIN_VARIABLES_HEIGHT,
  MIN_VARIABLES_WIDTH,
  useVariablesModalStore,
} from '@/stores/modals/variables/store'
import { useVariablesStore } from '@/stores/variables/store'
import type { Variable } from '@/stores/variables/types'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'

/**
 * Type options for variable type selection
 */
const TYPE_OPTIONS: ComboboxOption[] = [
  { label: 'Plain', value: 'plain' },
  { label: 'Number', value: 'number' },
  { label: 'Boolean', value: 'boolean' },
  { label: 'Object', value: 'object' },
  { label: 'Array', value: 'array' },
]

/**
 * UI constants for consistent styling and sizing
 */
const LINE_HEIGHT = 21
const MIN_EDITOR_HEIGHT = 120

/**
 * User-facing strings for errors, labels, and placeholders
 */
const STRINGS = {
  errors: {
    emptyName: 'Variable name cannot be empty',
    duplicateName: 'Name already in use',
  },
  labels: {
    name: 'Name',
    type: 'Type',
    value: 'Value',
  },
  placeholders: {
    name: 'variableName',
    number: '42',
    boolean: 'true',
    object: '{\n  "key": "value"\n}',
    array: '[\n  1, 2, 3\n]',
  },
  emptyState: 'No variables yet',
}

interface VariableHeaderProps {
  variable: Variable
  index: number
  isCollapsed: boolean
  onToggleCollapse: () => void
  onRemove: () => void
  canEdit: boolean
  pausedReason?: string
}

function VariableHeader({
  variable,
  index,
  isCollapsed,
  onToggleCollapse,
  onRemove,
  canEdit,
  pausedReason,
}: VariableHeaderProps) {
  return (
    <CollapsibleCardHeader
      collapsed={isCollapsed}
      aria-controls={`variable-content-${variable.id}`}
      onToggle={onToggleCollapse}
      actions={
        canEdit ? (
          <Button
            variant='ghost'
            size='icon-sm'
            onClick={onRemove}
            disabled={Boolean(pausedReason)}
            disabledReason={pausedReason}
            destructiveHover
            className='max-md:pointer-coarse:size-11'
            aria-label={`Delete ${variable.name || `variable ${index + 1}`}`}
          >
            <Trash className='size-3.5' />
          </Button>
        ) : undefined
      }
    >
      <span className='block truncate text-sm text-[var(--text-muted)]'>
        {variable.name || `Variable ${index + 1}`}
      </span>
      {variable.name && <Badge>{variable.type}</Badge>}
    </CollapsibleCardHeader>
  )
}

interface VariableValueInputProps {
  variable: Variable
  onUpdate: (variableId: string, field: 'name' | 'value' | 'type', value: any) => void
  readOnly: boolean
}

function VariableValueInput({ variable, onUpdate, readOnly }: VariableValueInputProps) {
  const variableValue =
    variable.value === ''
      ? ''
      : typeof variable.value === 'string'
        ? variable.value
        : JSON.stringify(variable.value)

  if (variable.type === 'object' || variable.type === 'array') {
    const lineCount = variableValue.split('\n').length
    const gutterWidth = calculateGutterWidth(lineCount)
    const placeholder =
      variable.type === 'object' ? STRINGS.placeholders.object : STRINGS.placeholders.array

    return (
      <Code.Container style={{ minHeight: `${MIN_EDITOR_HEIGHT}px` }}>
        <Code.Gutter width={gutterWidth}>
          {Array.from({ length: lineCount }, (_, i) => (
            <div
              key={i}
              className='font-mono text-xs text-[var(--text-muted)]'
              style={{ height: `${LINE_HEIGHT}px`, lineHeight: `${LINE_HEIGHT}px` }}
            >
              {i + 1}
            </div>
          ))}
        </Code.Gutter>
        <Code.Content paddingLeft={`${gutterWidth}px`}>
          <Code.Placeholder gutterWidth={gutterWidth} show={variableValue.length === 0}>
            {placeholder}
          </Code.Placeholder>
          <Editor
            value={variableValue}
            onValueChange={(newValue) => onUpdate(variable.id, 'value', newValue)}
            highlight={(code) => highlight(code, languages.json, 'json')}
            {...getCodeEditorProps()}
            disabled={readOnly}
          />
        </Code.Content>
      </Code.Container>
    )
  }

  return (
    <Input
      name='value'
      autoComplete='off'
      value={variableValue}
      aria-label={variable.name ? `Value for ${variable.name}` : 'Value'}
      onChange={(e) => onUpdate(variable.id, 'value', e.target.value)}
      disabled={readOnly}
      placeholder={
        variable.type === 'number'
          ? STRINGS.placeholders.number
          : variable.type === 'boolean'
            ? STRINGS.placeholders.boolean
            : undefined
      }
    />
  )
}

interface VariablesProps {
  /** Editors on an unlocked workflow see the add and delete commands. */
  canEdit: boolean
  /** Why editing is paused (offline); the commands stay visible but disabled. */
  pausedReason?: string
}

/**
 * Floating Variables modal component
 *
 * Matches the visual and interaction style of the Chat modal:
 * - Draggable and resizable within the canvas bounds
 * - Persists position and size
 * - Uses emcn Input/Code/Combobox components for a consistent UI
 */
export function Variables({ canEdit, pausedReason }: VariablesProps) {
  const readOnly = !canEdit || Boolean(pausedReason)
  const activeWorkflowId = useWorkflowRegistry((s) => s.activeWorkflowId)

  const { isOpen, position, width, height, setIsOpen, setPosition, setDimensions } =
    useVariablesModalStore(
      useShallow((s) => ({
        isOpen: s.isOpen,
        position: s.position,
        width: s.width,
        height: s.height,
        setIsOpen: s.setIsOpen,
        setPosition: s.setPosition,
        setDimensions: s.setDimensions,
      }))
    )

  const variables = useVariablesStore((s) => s.variables)

  const { collaborativeUpdateVariable, collaborativeAddVariable, collaborativeDeleteVariable } =
    useCollaborativeWorkflow()

  const workflowVariables = useMemo(
    () =>
      activeWorkflowId
        ? Object.values(variables).filter((v) => v.workflowId === activeWorkflowId)
        : [],
    [variables, activeWorkflowId]
  )

  const preventZoomRef = usePreventZoom()
  const { isFloatingLayout, updatePosition, updateDimensions } = useFloatLayout({
    ref: preventZoomRef,
    onPositionChange: setPosition,
    onDimensionsChange: setDimensions,
  })

  const actualPosition = getVariablesPosition(position, width, height)

  const { handlePointerDown: handleDragPointerDown } = useFloatDrag({
    position: actualPosition,
    width,
    height,
    onPositionChange: updatePosition,
  })

  useFloatBoundarySync({
    isOpen,
    position: actualPosition,
    width,
    height,
    onPositionChange: updatePosition,
  })

  const {
    cursor: resizeCursor,
    handleMouseMove: handleResizeMouseMove,
    handleMouseLeave: handleResizeMouseLeave,
    handlePointerDown: handleResizePointerDown,
  } = useFloatResize({
    position: actualPosition,
    width,
    height,
    onPositionChange: updatePosition,
    onDimensionsChange: updateDimensions,
    minWidth: MIN_VARIABLES_WIDTH,
    minHeight: MIN_VARIABLES_HEIGHT,
    maxWidth: MAX_VARIABLES_WIDTH,
    maxHeight: MAX_VARIABLES_HEIGHT,
  })

  const [collapsedById, setCollapsedById] = useState<Record<string, boolean>>({})
  const [localNames, setLocalNames] = useState<Record<string, string>>({})
  const [nameErrors, setNameErrors] = useState<Record<string, string>>({})
  const cleanupState = useCallback(
    (
      setter: React.Dispatch<React.SetStateAction<Record<string, any>>>,
      currentIds: Set<string>
    ) => {
      setter((prev) => {
        const filtered = Object.fromEntries(
          Object.entries(prev).filter(([id]) => currentIds.has(id))
        )
        return Object.keys(filtered).length !== Object.keys(prev).length ? filtered : prev
      })
    },
    []
  )

  useEffect(() => {
    const currentVariableIds = new Set(workflowVariables.map((v) => v.id))
    cleanupState(setCollapsedById, currentVariableIds)
    cleanupState(setLocalNames, currentVariableIds)
    cleanupState(setNameErrors, currentVariableIds)
  }, [workflowVariables, cleanupState])

  const toggleCollapsed = (variableId: string) => {
    setCollapsedById((prev) => ({
      ...prev,
      [variableId]: !prev[variableId],
    }))
  }

  const clearVariableState = (variableId: string, clearNames = true) => {
    if (clearNames) {
      setLocalNames((prev) => {
        const updated = { ...prev }
        delete updated[variableId]
        return updated
      })
    }
    setNameErrors((prev) => {
      if (!prev[variableId]) return prev
      const updated = { ...prev }
      delete updated[variableId]
      return updated
    })
  }

  const handleAddVariable = useCallback(() => {
    if (!activeWorkflowId || readOnly) return
    collaborativeAddVariable({
      name: '',
      type: 'plain',
      value: '',
      workflowId: activeWorkflowId,
    })
  }, [activeWorkflowId, collaborativeAddVariable, readOnly])

  const handleRemoveVariable = useCallback(
    (variableId: string) => {
      if (readOnly) return
      collaborativeDeleteVariable(variableId)
    },
    [collaborativeDeleteVariable, readOnly]
  )

  const handleUpdateVariable = useCallback(
    (variableId: string, field: 'name' | 'value' | 'type', value: any) => {
      if (readOnly) return
      collaborativeUpdateVariable(variableId, field, value)
    },
    [collaborativeUpdateVariable, readOnly]
  )
  const isDuplicateName = useCallback(
    (variableId: string, name: string): boolean => {
      const trimmedName = name.trim()
      return (
        !!trimmedName &&
        workflowVariables.some((v) => v.id !== variableId && v.name === trimmedName)
      )
    },
    [workflowVariables]
  )

  const handleVariableNameChange = useCallback(
    (variableId: string, newName: string) => {
      if (readOnly) return
      const validatedName = validateName(newName)
      setLocalNames((prev) => ({
        ...prev,
        [variableId]: validatedName,
      }))
      clearVariableState(variableId, false)
    },
    [readOnly]
  )

  const handleVariableNameBlur = useCallback(
    (variableId: string) => {
      if (readOnly) return
      const localName = localNames[variableId]
      if (localName === undefined) return

      const trimmedName = localName.trim()
      if (!trimmedName) {
        setNameErrors((prev) => ({
          ...prev,
          [variableId]: STRINGS.errors.emptyName,
        }))
        return
      }

      if (isDuplicateName(variableId, trimmedName)) {
        setNameErrors((prev) => ({
          ...prev,
          [variableId]: STRINGS.errors.duplicateName,
        }))
        return
      }

      collaborativeUpdateVariable(variableId, 'name', trimmedName)
      clearVariableState(variableId)
    },
    [localNames, isDuplicateName, collaborativeUpdateVariable, readOnly]
  )

  const handleVariableNameKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
    variableId: string
  ) => {
    if (isImeKeyEvent(e)) return
    if (e.key === 'Enter') {
      e.currentTarget.blur()
    } else if (e.key === 'Escape' && localNames[variableId] !== undefined) {
      // Reverts the unsaved name; the next Escape closes the panel.
      e.preventDefault()
      clearVariableState(variableId)
    }
  }

  const handleClose = () => {
    setIsOpen(false)
  }

  if (!isOpen) return null

  return (
    <div
      ref={preventZoomRef}
      role='dialog'
      aria-label='Variables'
      className={cn(FLOATING_PANEL_CLASS, FLOATING_PANEL_SHEET_CLASS)}
      style={{
        left: `${actualPosition.x}px`,
        top: `${actualPosition.y}px`,
        width: `${width}px`,
        height: `${height}px`,
        cursor: resizeCursor || undefined,
      }}
      onMouseMove={(event) => {
        if (isFloatingLayout()) handleResizeMouseMove(event)
      }}
      onMouseLeave={handleResizeMouseLeave}
      onPointerDown={(event) => {
        if (isFloatingLayout()) handleResizePointerDown(event)
      }}
      onKeyDown={(event) => closeFloatingPanelOnEscape(event, handleClose)}
    >
      {/* Header (drag handle) */}
      <div
        role='presentation'
        className='flex h-8 shrink-0 cursor-grab items-center justify-between bg-[var(--surface-1)] p-0 active:cursor-grabbing max-md:h-11 max-md:cursor-default md:touch-none'
        onPointerDown={(event) => {
          if (isFloatingLayout()) handleDragPointerDown(event)
        }}
      >
        <div className='flex items-center'>
          <span className='shrink-0 text-sm text-[var(--text-primary)]'>Variables</span>
        </div>
        <div className='flex items-center gap-2'>
          {canEdit && (
            <Button
              variant='quiet'
              size='icon-sm'
              mobileCompact
              disabled={Boolean(pausedReason)}
              disabledReason={pausedReason}
              onClick={(e) => {
                e.stopPropagation()
                handleAddVariable()
              }}
              aria-label='Add variable'
            >
              <Plus className='size-3.5' />
            </Button>
          )}
          <Button
            variant='quiet'
            size='icon-sm'
            mobileCompact
            onClick={handleClose}
            aria-label='Close variables panel'
          >
            <X className='size-3.5' />
          </Button>
        </div>
      </div>

      {/* Content */}
      <div className='flex flex-1 flex-col overflow-hidden pt-2'>
        {workflowVariables.length === 0 ? (
          <EmptyLine>{STRINGS.emptyState}</EmptyLine>
        ) : (
          <div className='h-full overflow-x-hidden overflow-y-auto'>
            <div className='w-full max-w-full space-y-2 overflow-hidden'>
              {workflowVariables.map((variable, index) => (
                <CollapsibleCardRoot
                  key={variable.id}
                  collapsed={collapsedById[variable.id] ?? false}
                  className='bg-[var(--surface-1)]'
                >
                  <VariableHeader
                    variable={variable}
                    index={index}
                    isCollapsed={collapsedById[variable.id] ?? false}
                    onToggleCollapse={() => toggleCollapsed(variable.id)}
                    onRemove={() => handleRemoveVariable(variable.id)}
                    canEdit={canEdit}
                    pausedReason={pausedReason}
                  />

                  {!(collapsedById[variable.id] ?? false) && (
                    <CollapsibleCardBody id={`variable-content-${variable.id}`} className='gap-1.5'>
                      <div className='flex flex-col gap-2'>
                        <Label className='text-control'>{STRINGS.labels.name}</Label>
                        <Input
                          name='name'
                          autoComplete='off'
                          value={localNames[variable.id] ?? variable.name}
                          onChange={(e) => handleVariableNameChange(variable.id, e.target.value)}
                          onBlur={() => handleVariableNameBlur(variable.id)}
                          onKeyDown={(e) => handleVariableNameKeyDown(e, variable.id)}
                          placeholder={STRINGS.placeholders.name}
                          disabled={readOnly}
                        />
                        {nameErrors[variable.id] && (
                          <FieldError>{nameErrors[variable.id]}</FieldError>
                        )}
                      </div>

                      <div className='flex flex-col gap-2'>
                        <Label className='text-control'>{STRINGS.labels.type}</Label>
                        <Combobox
                          options={TYPE_OPTIONS}
                          value={variable.type}
                          onChange={(value) => handleUpdateVariable(variable.id, 'type', value)}
                          disabled={readOnly}
                        />
                      </div>

                      <div className='flex flex-col gap-2'>
                        <Label className='text-control'>{STRINGS.labels.value}</Label>
                        <div className='relative'>
                          <VariableValueInput
                            variable={variable}
                            onUpdate={handleUpdateVariable}
                            readOnly={readOnly}
                          />
                        </div>
                      </div>
                    </CollapsibleCardBody>
                  )}
                </CollapsibleCardRoot>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
