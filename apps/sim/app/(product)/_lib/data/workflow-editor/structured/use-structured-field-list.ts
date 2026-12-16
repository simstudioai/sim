import { useRef, useState } from 'react'
import {
  createDefaultInputFormatField,
  isFileFieldType,
  parseInputFormatFiles,
} from '@/lib/workflows/input-format'
import {
  controlValueToFiles,
  defaultFileFieldMode,
  filesToControlValue,
  type InputFormatFieldState,
  serializeInputFormatFiles,
} from '@/app/(product)/_lib/data/workflow-editor/structured/input-format-files'
import type { FileValueUpdate } from '@/app/(product)/_lib/data/workflow-editor/uploads'
import { useSubBlockValue } from '@/app/(product)/_lib/data/workflow-editor/use-sub-block-value'
import { useSubBlockStore } from '@/stores/workflows/subblock/store'

/** A field as stored: an id and a name, the rest filled in as the author edits. */
export type StructuredField = Pick<InputFormatFieldState, 'id' | 'name'> &
  Partial<Omit<InputFormatFieldState, 'id' | 'name'>>

type FileFieldMode = 'upload' | 'json'

interface UseStructuredFieldListOptions {
  blockId: string
  subBlockId: string
  isPreview: boolean
  previewValue?: unknown
  disabled: boolean
}

/** Drops control characters, quotes and backslashes from a field name, and trims it. */
const validateFieldName = (name: string): string => name.replace(/[\x00-\x1F"\\]/g, '').trim()

/**
 * A stored list of named fields, the shape the Start block's inputs and the Response block's
 * outputs share: add, remove (the last one is cleared rather than removed), rename, retype,
 * fold, and a file field's value as an uploader or JSON.
 */
export function useStructuredFieldList({
  blockId,
  subBlockId,
  isPreview,
  previewValue,
  disabled,
}: UseStructuredFieldListOptions) {
  const [storeValue, setStoreValue] = useSubBlockValue<StructuredField[]>(blockId, subBlockId)
  const [fileFieldModes, setFileFieldModes] = useState<Record<string, FileFieldMode>>({})
  const [fallbackField] = useState<StructuredField>(createDefaultInputFormatField)

  const value = isPreview ? previewValue : storeValue
  const fields: StructuredField[] =
    Array.isArray(value) && value.length > 0 ? value : [fallbackField]
  const isReadOnly = isPreview || disabled

  const addField = () => {
    if (isReadOnly) return
    setStoreValue([...fields, createDefaultInputFormatField()])
  }

  const removeField = (id: string) => {
    if (isReadOnly) return
    if (fields.length === 1) {
      setStoreValue([createDefaultInputFormatField()])
      return
    }
    setStoreValue(fields.filter((field) => field.id !== id))
  }

  const updateField = <Key extends keyof StructuredField>(
    id: string,
    key: Key,
    next: StructuredField[Key]
  ) => {
    if (isReadOnly) return
    const updated = key === 'name' && typeof next === 'string' ? validateFieldName(next) : next
    setStoreValue(fields.map((field) => (field.id === id ? { ...field, [key]: updated } : field)))
  }

  const toggleCollapse = (id: string) => {
    if (isReadOnly) return
    setStoreValue(
      fields.map((field) => (field.id === id ? { ...field, collapsed: !field.collapsed } : field))
    )
  }

  /**
   * The uploader is offered only while it can show the stored value losslessly (empty, or every
   * entry a run-ready file); anything else stays in JSON so saving cannot drop what it cannot show.
   */
  const fileFieldMode = (
    field: StructuredField
  ): { mode: FileFieldMode; canUseUploader: boolean } => {
    const canUseUploader = defaultFileFieldMode(field.value) === 'upload'
    return {
      mode: canUseUploader ? (fileFieldModes[field.id] ?? 'upload') : 'json',
      canUseUploader,
    }
  }

  const toggleFileFieldMode = (field: StructuredField) => {
    const { mode } = fileFieldMode(field)
    setFileFieldModes((current) => ({
      ...current,
      [field.id]: mode === 'upload' ? 'json' : 'upload',
    }))
  }

  /** A file field's stored run-ready files in the uploader's value shape. */
  const fieldUploads = (field: StructuredField) =>
    filesToControlValue(parseInputFormatFiles(field.value))

  const fileFieldModeRef = useRef(fileFieldMode)
  fileFieldModeRef.current = fileFieldMode

  /**
   * Writes a file field from the stored fields rather than this render's, which stop tracking
   * edits once the editor unmounts and an upload can finish after that. Returns false, writing
   * nothing, when the field no longer holds uploads: the value may be JSON typed meanwhile.
   */
  const updateFieldFiles = (id: string, update: FileValueUpdate): boolean => {
    if (isReadOnly) return false
    const stored = useSubBlockStore.getState().getValue(blockId, subBlockId)
    const current: StructuredField[] = Array.isArray(stored) && stored.length > 0 ? stored : fields
    const field = current.find((candidate) => candidate.id === id)
    if (!field || !isFileFieldType(field.type) || fileFieldModeRef.current(field).mode !== 'upload')
      return false
    const files = parseInputFormatFiles(field.value)
    const updated = update(filesToControlValue(files))
    if (updated === undefined) return false
    const nextValue = serializeInputFormatFiles(controlValueToFiles(updated, files))
    setStoreValue(
      current.map((entry) => (entry.id === id ? { ...entry, value: nextValue } : entry))
    )
    return true
  }

  return {
    fields,
    isReadOnly,
    addField,
    removeField,
    updateField,
    toggleCollapse,
    fileFieldMode,
    toggleFileFieldMode,
    fieldUploads,
    updateFieldFiles,
  }
}
