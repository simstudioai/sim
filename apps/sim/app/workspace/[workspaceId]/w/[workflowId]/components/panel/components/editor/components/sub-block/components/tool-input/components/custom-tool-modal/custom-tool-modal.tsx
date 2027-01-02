'use client'

import { useEffect, useMemo, useState } from 'react'
import {
  ChipConfirmModal,
  ChipModal,
  ChipModalBody,
  ChipModalFooter,
  ChipModalHeader,
  ChipModalTabs,
  ChipSwitch,
  FieldError,
} from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { UnsavedChangesModal } from '@/components/unsaved-changes-modal/unsaved-changes-modal'
import { toastError } from '@/lib/api/client/error-toast'
import {
  CUSTOM_TOOL_DELETE_CONFIRM_TEXT,
  CustomToolCodeField,
  CustomToolSchemaField,
  extractSchemaParameters,
  validateCustomToolSchema,
} from '@/app/workspace/[workspaceId]/components/custom-tool-editor'
import { useWorkflowScope } from '@/app/workspace/[workspaceId]/providers/workflow-scope-provider'
import {
  useCreateCustomTool,
  useCustomTools,
  useDeleteCustomTool,
  useUpdateCustomTool,
} from '@/hooks/queries/custom-tools'

const logger = createLogger('CustomToolModal')

interface CustomToolModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSave: (tool: CustomTool) => void
  onDelete?: (toolId: string) => void
  blockId: string
  initialValues?: {
    id?: string
    schema: any
    code: string
  }
}

export interface CustomTool {
  type: 'custom-tool'
  id?: string
  title: string
  name: string
  description: string
  schema: any
  code: string
  params: Record<string, string>
  isExpanded?: boolean
}

type ToolSection = 'schema' | 'code'

const TOOL_TABS = [
  { value: 'schema', label: 'Schema' },
  { value: 'code', label: 'Code' },
] as const

export function CustomToolModal({
  open,
  onOpenChange,
  onSave,
  onDelete,
  blockId,
  initialValues,
}: CustomToolModalProps) {
  const { workspaceId } = useWorkflowScope()
  const [activeSection, setActiveSection] = useState<ToolSection>('schema')
  const [jsonSchema, setJsonSchema] = useState('')
  const [functionCode, setFunctionCode] = useState('')
  const [schemaError, setSchemaError] = useState<string | null>(null)
  const [isEditing, setIsEditing] = useState(false)
  const [toolId, setToolId] = useState<string | undefined>(undefined)
  const [initialJsonSchema, setInitialJsonSchema] = useState('')
  const [initialFunctionCode, setInitialFunctionCode] = useState('')
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [showDiscardAlert, setShowDiscardAlert] = useState(false)

  const schemaParameters = useMemo(() => extractSchemaParameters(jsonSchema), [jsonSchema])

  const createToolMutation = useCreateCustomTool()
  const updateToolMutation = useUpdateCustomTool()
  const deleteToolMutation = useDeleteCustomTool()
  const isSaving = createToolMutation.isPending || updateToolMutation.isPending
  const { data: customTools = [] } = useCustomTools(workspaceId)

  useEffect(() => {
    if (!open) return

    if (initialValues) {
      try {
        const schemaValue =
          typeof initialValues.schema === 'string'
            ? initialValues.schema
            : JSON.stringify(initialValues.schema, null, 2)
        const codeValue = initialValues.code || ''
        setJsonSchema(schemaValue)
        setFunctionCode(codeValue)
        setInitialJsonSchema(schemaValue)
        setInitialFunctionCode(codeValue)
        setIsEditing(true)
        setToolId(initialValues.id)
      } catch (error) {
        logger.error('Error initializing form with initial values:', { error })
        setSchemaError("Couldn't load tool")
      }
    } else {
      resetForm()
    }
  }, [open])

  const resetForm = () => {
    setJsonSchema('')
    setFunctionCode('')
    setInitialJsonSchema('')
    setInitialFunctionCode('')
    setSchemaError(null)
    setActiveSection('schema')
    setIsEditing(false)
    setToolId(undefined)
    setShowDiscardAlert(false)
  }

  const handleClose = () => {
    resetForm()
    onOpenChange(false)
  }

  /** The error lives in the shared tab row; only the schema editor raises one. */
  const activeError = activeSection === 'schema' ? schemaError : null

  const isSchemaValid = useMemo(() => validateCustomToolSchema(jsonSchema).isValid, [jsonSchema])

  const edited = jsonSchema !== initialJsonSchema || functionCode !== initialFunctionCode
  const canSave = !isEditing || edited
  const hasUnsavedChanges = isEditing
    ? edited
    : jsonSchema.trim().length > 0 || functionCode.trim().length > 0

  const handleCloseAttempt = () => {
    if (hasUnsavedChanges) {
      setShowDiscardAlert(true)
    } else {
      handleClose()
    }
  }

  const handleConfirmDiscard = () => {
    setShowDiscardAlert(false)
    handleClose()
  }

  const handleSave = async () => {
    try {
      if (!jsonSchema) {
        setSchemaError('Schema cannot be empty')
        setActiveSection('schema')
        return
      }

      const { isValid, error } = validateCustomToolSchema(jsonSchema)
      if (!isValid) {
        setSchemaError(error)
        setActiveSection('schema')
        return
      }

      setSchemaError(null)

      const schema = JSON.parse(jsonSchema)
      const name = schema.function.name
      const description = schema.function.description || ''

      let toolIdToUpdate: string | undefined = toolId
      if (isEditing && !toolIdToUpdate && initialValues?.schema) {
        const originalName = initialValues.schema.function?.name
        if (originalName) {
          const originalTool = customTools.find(
            (tool) => tool.schema?.function?.name === originalName
          )
          if (originalTool) {
            toolIdToUpdate = originalTool.id
          }
        }
      }

      let savedToolId: string | undefined

      if (isEditing && toolIdToUpdate) {
        await updateToolMutation.mutateAsync({
          workspaceId,
          toolId: toolIdToUpdate,
          updates: {
            title: name,
            schema,
            code: functionCode || '',
          },
        })
        savedToolId = toolIdToUpdate
      } else {
        const result = await createToolMutation.mutateAsync({
          workspaceId,
          tool: {
            title: name,
            schema,
            code: functionCode || '',
          },
        })
        savedToolId = result?.[0]?.id
      }

      const customTool: CustomTool = {
        type: 'custom-tool',
        id: savedToolId,
        title: name,
        name,
        description,
        schema,
        code: functionCode || '',
        params: {},
        isExpanded: true,
      }

      onSave(customTool)
      handleClose()
    } catch (error) {
      logger.error('Failed to save custom tool', error)
      toastError("Couldn't save tool", error)
    }
  }

  const handleJsonSchemaChange = (value: string) => {
    setJsonSchema(value)

    if (value.trim()) {
      const { error } = validateCustomToolSchema(value)
      setSchemaError(error)
    } else {
      setSchemaError(null)
    }
  }

  const handleDelete = async () => {
    if (!toolId || !isEditing) return

    await deleteToolMutation.mutateAsync({ workspaceId, toolId })
    logger.info('Deleted custom tool', { toolId })
    onDelete?.(toolId)
    handleClose()
  }

  return (
    <>
      <ChipModal
        open={open}
        onOpenChange={handleCloseAttempt}
        dismissDisabled={isSaving}
        srTitle={isEditing ? 'Edit agent tool' : 'Create agent tool'}
        size='xl'
        fixedHeight
      >
        <ChipModalHeader onClose={handleCloseAttempt}>
          {isEditing ? 'Edit agent tool' : 'Create agent tool'}
        </ChipModalHeader>

        {/*
          The body is the scroll region so tall schema/code content stays inside
          the modal and the footer (Next/Save) is always reachable. The EnvVar,
          Tag, and schema-param autocompletes render their menus in portaled
          popovers (never clipped by this scroll boundary) and anchor to a
          caret-positioned element inside the editor wrapper, so the menus track
          the caret as the body scrolls.
        */}
        <ChipModalTabs className='min-h-6'>
          <ChipSwitch
            className='shrink-0'
            options={TOOL_TABS}
            aria-label='Tool section'
            value={activeSection}
            onChange={setActiveSection}
          />
          <FieldError className='min-w-0 truncate'>{activeError}</FieldError>
        </ChipModalTabs>
        <ChipModalBody flush className='gap-2'>
          {activeSection === 'schema' && (
            <CustomToolSchemaField
              value={jsonSchema}
              onChange={handleJsonSchemaChange}
              error={!!schemaError}
            />
          )}

          {activeSection === 'code' && (
            <CustomToolCodeField
              value={functionCode}
              onChange={setFunctionCode}
              schemaParameters={schemaParameters}
              workspaceId={workspaceId}
              blockId={blockId}
            />
          )}
        </ChipModalBody>

        {activeSection === 'schema' && (
          <ChipModalFooter
            onCancel={handleClose}
            secondaryActions={
              isEditing
                ? [
                    {
                      label: 'Delete',
                      onClick: () => setShowDeleteConfirm(true),
                      destructiveHover: true,
                    },
                  ]
                : undefined
            }
            primaryAction={{
              label: 'Next',
              onClick: () => setActiveSection('code'),
              disabled: !isSchemaValid || !!schemaError,
            }}
          />
        )}

        {activeSection === 'code' && (
          <ChipModalFooter
            onCancel={handleClose}
            secondaryActions={[
              isEditing
                ? {
                    label: 'Delete',
                    onClick: () => setShowDeleteConfirm(true),
                    destructiveHover: true,
                    disabled: isSaving,
                  }
                : { label: 'Back', onClick: () => setActiveSection('schema'), disabled: isSaving },
            ]}
            primaryAction={{
              label: isEditing
                ? isSaving
                  ? 'Saving…'
                  : 'Save'
                : isSaving
                  ? 'Creating…'
                  : 'Create',
              onClick: () => void handleSave(),
              disabled: !isSchemaValid || !!schemaError || !canSave || isSaving,
            }}
          />
        )}
      </ChipModal>

      <ChipConfirmModal
        open={showDeleteConfirm}
        onOpenChange={setShowDeleteConfirm}
        title={`Delete ${initialValues?.schema?.function?.name ?? 'custom tool'}`}
        text={CUSTOM_TOOL_DELETE_CONFIRM_TEXT}
        confirm={{
          label: 'Delete',
          onClick: handleDelete,
          pendingLabel: 'Deleting…',
        }}
      />

      <UnsavedChangesModal
        open={showDiscardAlert}
        onOpenChange={setShowDiscardAlert}
        onDiscard={handleConfirmDiscard}
      />
    </>
  )
}
