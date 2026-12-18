'use client'

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ChipInput, cn, toast } from '@sim/emcn'
import { ArrowLeft } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { countPasteRows } from '@sim/utils/paste'
import { useRouter } from 'next/navigation'
import { saveDiscardActions } from '@/components/settings/save-discard-actions'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import { setRecordValue } from '@/lib/core/utils/records'
import {
  clearPendingCredentialCreateRequest,
  PENDING_CREDENTIAL_CREATE_REQUEST_EVENT,
  type PendingCredentialCreateRequest,
  readPendingCredentialCreateRequest,
} from '@/lib/credentials/client-state'
import type { SecretChanges } from '@/lib/organization-secrets/validation'
import { RowActionsMenu } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SecretValueField } from '@/app/workspace/[workspaceId]/settings/components/secrets/components/secret-value-field'
import { SettingsEmptyState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { isValidEnvVarName } from '@/executor/constants'
import { getAlreadySetNames } from '@/hooks/queries/environment'

const logger = createLogger('SecretsManager')

const GRID_COLS = 'grid grid-cols-[minmax(0,1fr)_8px_minmax(0,1fr)_auto] items-center'
const COL_SPAN_ALL = 'col-span-4'
const MAX_ENV_PASTE_ROWS = 10_000

/** Copies a secret's name and confirms with a toast. */
function copyName(key: string) {
  void navigator.clipboard.writeText(key)
  toast.success('Copied name to clipboard')
}

interface SecretRowMenuProps {
  /** Copies the secret's name. */
  onCopyName: () => void
  /** Opens credential details; omit when the row has no backing credential. */
  onViewDetails?: () => void
  /** Deletes the secret (or clears the draft row); omit when the caller can't delete. */
  onDelete?: () => void
}

/**
 * Trailing `...` actions menu for a secret row. Mirrors the Teammates /
 * Organization member menu so the settings experience is consistent.
 */
function SecretRowMenu({ onCopyName, onViewDetails, onDelete }: SecretRowMenuProps) {
  return (
    <RowActionsMenu
      label='Secret actions'
      triggerClassName='ml-2'
      actions={[
        ...(onViewDetails ? [{ label: 'View details', onSelect: onViewDetails }] : []),
        { label: 'Copy name', onSelect: onCopyName },
        ...(onDelete ? [{ label: 'Delete', destructive: true, onSelect: onDelete }] : []),
      ]}
    />
  )
}

const generateRowId = (() => {
  let counter = 0
  return () => {
    counter += 1
    return Date.now() + counter
  }
})()

const createEmptyEnvVar = (): UIEnvironmentVariable => ({
  key: '',
  value: '',
  id: generateRowId(),
})

interface UIEnvironmentVariable {
  key: string
  value: string
  id?: number
}

/**
 * Updates an env var array with auto-add (new empty row when typing in last)
 * and auto-remove (drop non-last empty rows).
 */
function updateEnvVarArray(
  vars: UIEnvironmentVariable[],
  index: number,
  field: 'key' | 'value',
  value: string
): UIEnvironmentVariable[] {
  const updated = [...vars]
  if (updated[index]) {
    updated[index] = { ...updated[index], [field]: value }
  }

  const lastIdx = updated.length - 1
  if (index === lastIdx && updated[lastIdx] && (updated[lastIdx].key || updated[lastIdx].value)) {
    updated.push(createEmptyEnvVar())
  }

  const lastIndex = updated.length - 1
  return updated.filter((v, i) => i === lastIndex || v.key !== '' || v.value !== '')
}

function applyVariableEdits(
  baseline: Record<string, string>,
  edited: Record<string, string>,
  latest: Record<string, string>
): Record<string, string> {
  const merged = { ...latest }
  for (const [key, value] of Object.entries(edited)) {
    if (baseline[key] !== value) setRecordValue(merged, key, value)
  }
  for (const key of Object.keys(baseline)) {
    if (!Object.hasOwn(edited, key)) delete merged[key]
  }
  return merged
}

/**
 * Validates an environment variable key.
 * Returns an error message if invalid, undefined if valid.
 */
function validateEnvVarKey(key: string): string | undefined {
  if (!key) return undefined
  if (key.includes(' ')) return 'Spaces are not allowed'
  if (!isValidEnvVarName(key)) return 'Only letters, numbers, and underscores allowed'
  return undefined
}

/**
 * Parses a single `.env`-style line into a key/value pair.
 * Handles `export KEY=VALUE`, quoted values, inline comments, and base64 false positives.
 * Returns null for blank lines, comments, and invalid entries.
 */
function parseEnvVarLine(line: string): UIEnvironmentVariable | null {
  const trimmed = line.trim()
  if (!trimmed || trimmed.startsWith('#')) return null

  const withoutExport = trimmed.replace(/^export\s+/, '')
  const equalIndex = withoutExport.indexOf('=')
  if (equalIndex === -1 || equalIndex === 0) return null

  const potentialKey = withoutExport.substring(0, equalIndex).trim()
  if (!isValidEnvVarName(potentialKey)) return null

  let value = withoutExport.substring(equalIndex + 1)

  const looksLikeBase64Key = /^[A-Za-z0-9+/]+$/.test(potentialKey) && !potentialKey.includes('_')
  const valueIsJustPadding = /^=+$/.test(value.trim())
  if (looksLikeBase64Key && valueIsJustPadding && potentialKey.length > 20) return null

  const trimmedValue = value.trim()
  if (
    !trimmedValue.startsWith('"') &&
    !trimmedValue.startsWith("'") &&
    !trimmedValue.startsWith('`')
  ) {
    const commentIndex = value.search(/\s#/)
    if (commentIndex !== -1) value = value.substring(0, commentIndex)
  }

  value = value.trim()

  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")) ||
      (value.startsWith('`') && value.endsWith('`')))
  ) {
    value = value.slice(1, -1)
  }

  return { key: potentialKey, value, id: generateRowId() }
}

/** Parses an array of raw text lines, returning only valid non-empty KEY=VALUE entries. */
function parseValidEnvVars(lines: string[]): UIEnvironmentVariable[] {
  const result: UIEnvironmentVariable[] = []
  for (const line of lines) {
    const parsed = parseEnvVarLine(line)
    if (parsed?.key && parsed.value) {
      result.push(parsed)
    }
  }
  return result
}

/** Shown under a row whose value was not saved because its name already has one. */
function AlreadySetNote() {
  return (
    <div
      className={cn(COL_SPAN_ALL, 'mt-[-4px] text-[var(--text-error)] text-caption leading-tight')}
    >
      Already has a value. Save again to replace it.
    </div>
  )
}

interface WorkspaceVariableRowProps {
  envKey: string
  value: string
  renamingKey: string | null
  pendingKeyValue: string
  hasCredential: boolean
  canEdit: boolean
  canReveal: boolean
  /** Renaming creates a new key + deletes the old, so it also needs create access. */
  canRename: boolean
  alreadySet: boolean
  onRenameStart: (key: string) => void
  onPendingKeyChange: (value: string) => void
  onRenameEnd: (key: string, value: string) => void
  onValueChange: (key: string, value: string) => void
  onDelete?: (key: string) => void
  onViewDetails?: (envKey: string) => void
  placeholder?: string
}

function WorkspaceVariableRow({
  envKey,
  value,
  renamingKey,
  pendingKeyValue,
  hasCredential,
  canEdit,
  canReveal,
  canRename,
  alreadySet,
  onRenameStart,
  onPendingKeyChange,
  onRenameEnd,
  onValueChange,
  onDelete,
  onViewDetails,
  placeholder,
}: WorkspaceVariableRowProps) {
  /**
   * Salts the generated `name` attributes so password managers can't match them
   * against a known field. `useId` is stable across SSR and hydration and across
   * re-renders — a fresh `generateShortId()` per render would patch six DOM
   * attributes on every keystroke, and a module-scope one would differ between
   * the server and browser bundles.
   */
  const autofillSalt = useId()

  return (
    <div className='contents'>
      <ChipInput
        className={cn(!canRename && 'cursor-text')}
        value={renamingKey === envKey ? pendingKeyValue : envKey}
        onChange={(e) => {
          if (!canRename) return
          if (renamingKey !== envKey) onRenameStart(envKey)
          onPendingKeyChange(e.target.value)
        }}
        onBlur={() => onRenameEnd(envKey, value)}
        name={`workspace_env_key_${envKey}_${autofillSalt}`}
        autoComplete='off'
        autoCapitalize='off'
        spellCheck='false'
        readOnly
        onFocus={(e) => {
          if (canRename) e.target.removeAttribute('readOnly')
        }}
      />
      <div />
      <SecretValueField
        value={value}
        onChange={(next) => onValueChange(envKey, next)}
        canEdit={canEdit}
        canReveal={canReveal}
        placeholder={placeholder}
        name={`workspace_env_value_${envKey}_${autofillSalt}`}
      />
      <SecretRowMenu
        onCopyName={() => copyName(envKey)}
        onViewDetails={hasCredential && onViewDetails ? () => onViewDetails(envKey) : undefined}
        onDelete={canEdit && onDelete ? () => onDelete(envKey) : undefined}
      />
      {alreadySet && <AlreadySetNote />}
    </div>
  )
}

interface NewWorkspaceVariableRowProps {
  envVar: UIEnvironmentVariable
  index: number
  alreadySet: boolean
  onUpdate: (index: number, field: 'key' | 'value', value: string) => void
  onPaste?: (e: React.ClipboardEvent<HTMLInputElement>, index: number) => void
}

function NewWorkspaceVariableRow({
  envVar,
  index,
  alreadySet,
  onUpdate,
  onPaste,
}: NewWorkspaceVariableRowProps) {
  /**
   * Salts the generated `name` attributes so password managers can't match them
   * against a known field. `useId` is stable across SSR and hydration and across
   * re-renders — a fresh `generateShortId()` per render would patch six DOM
   * attributes on every keystroke, and a module-scope one would differ between
   * the server and browser bundles.
   */
  const autofillSalt = useId()

  const keyError = validateEnvVarKey(envVar.key)
  const hasContent = Boolean(envVar.key || envVar.value)

  return (
    <div className='contents'>
      <ChipInput
        data-input-type='key'
        error={Boolean(keyError)}
        value={envVar.key}
        onChange={(e) => onUpdate(index, 'key', e.target.value)}
        onPaste={onPaste ? (e) => onPaste(e, index) : undefined}
        placeholder='API_KEY'
        name={`new_workspace_key_${envVar.id || index}_${autofillSalt}`}
        autoComplete='off'
        autoCapitalize='off'
        spellCheck='false'
        readOnly
        onFocus={(e) => e.target.removeAttribute('readOnly')}
      />
      <div />
      <SecretValueField
        data-input-type='value'
        value={envVar.value}
        onChange={(next) => onUpdate(index, 'value', next)}
        onPaste={onPaste ? (e) => onPaste(e, index) : undefined}
        placeholder='Enter value'
        name={`new_workspace_value_${envVar.id || index}_${autofillSalt}`}
        className='ml-0'
      />
      {hasContent ? (
        <SecretRowMenu
          onCopyName={() => copyName(envVar.key)}
          onDelete={() => {
            onUpdate(index, 'key', '')
            onUpdate(index, 'value', '')
          }}
        />
      ) : (
        <div />
      )}
      {keyError && (
        <div
          className={cn(
            COL_SPAN_ALL,
            'mt-[-4px] text-[var(--text-error)] text-caption leading-tight'
          )}
        >
          {keyError}
        </div>
      )}
      {alreadySet && <AlreadySetNote />}
    </div>
  )
}

export interface SecretRowAccess {
  canEdit: boolean
  canReveal: boolean
  description?: string | null
  detailsHref?: string
}

interface SecretsEditorProps {
  back?: { text: string; href: string }
  sectionLabel: string
  variables?: Record<string, string>
  canCreate: boolean
  rowAccess?: ReadonlyMap<string, SecretRowAccess>
  /**
   * Names that have a secret record but no value yet, from the same read as `variables`. Each gets
   * a row its admins can fill, and leaving the row empty saves nothing for it. A name that is in
   * `variables` is ignored. Keep the array stable between renders: a new one re-seeds an unedited
   * draft.
   */
  unsetNames?: readonly string[]
  personal?: {
    variables?: Record<string, { key: string; value: string }>
    save: (variables: Record<string, string>) => Promise<unknown>
  }
  /**
   * `expectUnset` lists the `upsert` names this page has not shown a value for, so a save can refuse
   * to replace one; {@link getAlreadySetNames} reads that refusal. Organization secrets ignore it.
   * A save that stores `upsert` before `remove` calls `onUpserted` in between.
   */
  save: (changes: SecretChanges, expectUnset: string[], onUpserted: () => void) => Promise<unknown>
  isLoading: boolean
  isSaving: boolean
  /** Supports the existing workspace credential-picker deep link. */
  workspaceId?: string
}

export function SecretsEditor({
  back,
  sectionLabel,
  variables: loadedVariables,
  unsetNames,
  canCreate: canCreateWorkspaceSecret,
  rowAccess,
  personal,
  save,
  isLoading,
  isSaving: isListSaving,
  workspaceId,
}: SecretsEditorProps) {
  const autofillSalt = useId()
  const router = useRouter()
  const personalEnvData = personal?.variables
  const hasPersonal = Boolean(personal)
  const [envVars, setEnvVars] = useState<UIEnvironmentVariable[]>([])
  const [workspaceDraft, setWorkspaceDraft] = useState<{
    variables: Record<string, string>
    /**
     * What `variables` is compared with: the values this page has shown or stored, never one that
     * arrived while its name was being edited.
     */
    saved: Record<string, string>
    rows: UIEnvironmentVariable[]
    /**
     * Names whose empty value in `variables` means "no value yet". Kept with the draft, so a
     * refresh that shows one filled while the draft has edits can't turn its empty value into a
     * row that can be renamed or deleted.
     */
    unset: ReadonlySet<string>
    /** Names a save was refused for because they have a value, so saving again replaces it. */
    alreadySet: ReadonlySet<string>
  }>(() => ({
    variables: {},
    saved: {},
    rows: [createEmptyEnvVar()],
    unset: new Set(),
    alreadySet: new Set(),
  }))
  const workspaceVars = workspaceDraft.variables
  const savedWorkspaceVars = workspaceDraft.saved
  const newWorkspaceRows = workspaceDraft.rows
  const unsetKeys = workspaceDraft.unset
  const alreadySetKeys = workspaceDraft.alreadySet
  const [searchTerm, setSearchTerm] = useSettingsSearch()
  const [renamingKey, setRenamingKey] = useState<string | null>(null)
  const [pendingKeyValue, setPendingKeyValue] = useState<string>('')
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const initialVarsRef = useRef<UIEnvironmentVariable[]>([])
  const acknowledgedPersonalRef = useRef<{
    data: typeof personalEnvData
    hasPersonal: boolean
  } | null>(null)
  const acknowledgedWorkspaceRef = useRef<Record<string, string> | undefined>(undefined)

  /**
   * The saved values plus an empty one for each name with no value yet, so those names go through
   * the same draft, diff and save as every other row. Memoized: a new object re-seeds the draft.
   */
  const { variables, loadedUnset } = useMemo(() => {
    const names = new Set(
      loadedVariables
        ? (unsetNames ?? []).filter((name) => !Object.hasOwn(loadedVariables, name))
        : []
    )
    return {
      loadedUnset: names,
      variables:
        names.size > 0
          ? { ...loadedVariables, ...Object.fromEntries([...names].map((name) => [name, ''])) }
          : loadedVariables,
    }
  }, [loadedVariables, unsetNames])

  const filteredEnvVars = useMemo(() => {
    const mapped = envVars.map((envVar, index) => ({ envVar, originalIndex: index }))
    if (!searchTerm.trim()) return mapped
    const term = searchTerm.toLowerCase()
    return mapped.filter(({ envVar }) => envVar.key.toLowerCase().includes(term))
  }, [envVars, searchTerm])

  /**
   * The row has no description column, so a description-only match is legible
   * only on the secret's detail page. Personal secrets carry no shared
   * description and stay key-only.
   */
  const filteredWorkspaceEntries = useMemo(() => {
    const entries = Object.entries(workspaceVars)
    if (!searchTerm.trim()) return entries
    const term = searchTerm.toLowerCase()
    return entries.filter(
      ([key]) =>
        key.toLowerCase().includes(term) ||
        Boolean(rowAccess?.get(key)?.description?.toLowerCase().includes(term))
    )
  }, [workspaceVars, searchTerm, rowAccess])

  const filteredNewWorkspaceRows = useMemo(() => {
    const mapped = newWorkspaceRows.map((row, index) => ({ row, originalIndex: index }))
    if (!searchTerm.trim()) return mapped
    const term = searchTerm.toLowerCase()
    return mapped.filter(({ row }) => row.key.toLowerCase().includes(term))
  }, [newWorkspaceRows, searchTerm])

  /** A name with no value yet overrides no personal secret until a value is typed for it. */
  const allWorkspaceKeys = useMemo(() => {
    const keys = new Set(
      Object.keys(workspaceVars).filter((key) => workspaceVars[key] || !unsetKeys.has(key))
    )
    for (const row of newWorkspaceRows) {
      if (row.key) keys.add(row.key)
    }
    return keys
  }, [workspaceVars, newWorkspaceRows, unsetKeys])

  const hasChanges = useMemo(() => {
    const initialVars = initialVarsRef.current.filter((v) => v.key || v.value)
    const currentVars = envVars.filter((v) => v.key || v.value)
    const initialMap = new Map(initialVars.map((v) => [v.key, v.value]))
    const currentMap = new Map(currentVars.map((v) => [v.key, v.value]))

    if (initialMap.size !== currentMap.size) return true

    for (const [key, value] of currentMap) {
      if (initialMap.get(key) !== value) return true
    }

    for (const key of initialMap.keys()) {
      if (!currentMap.has(key)) return true
    }

    const before = savedWorkspaceVars
    const after = workspaceVars
    const allKeys = new Set([...Object.keys(before), ...Object.keys(after)])

    if (Object.keys(before).length !== Object.keys(after).length) return true

    for (const key of allKeys) {
      if (before[key] !== after[key]) return true
    }

    if (newWorkspaceRows.some((row) => row.key || row.value)) return true
    if (renamingKey && pendingKeyValue !== renamingKey) return true

    return false
  }, [envVars, workspaceVars, savedWorkspaceVars, newWorkspaceRows, renamingKey, pendingKeyValue])

  const initialPersonalVariables = Object.fromEntries(
    initialVarsRef.current.filter((row) => row.key).map(({ key, value }) => [key, value])
  )
  const hasIncompleteRows =
    newWorkspaceRows.some((row) => Boolean(row.key) !== Boolean(row.value)) ||
    envVars.some(
      (row) =>
        Boolean(row.key) !== Boolean(row.value) &&
        (!Object.hasOwn(initialPersonalVariables, row.key) ||
          initialPersonalVariables[row.key] !== row.value)
    )

  const hasConflicts = useMemo(() => {
    return envVars.some((envVar) => !!envVar.key && allWorkspaceKeys.has(envVar.key))
  }, [envVars, allWorkspaceKeys])

  const hasInvalidKeys = useMemo(() => {
    const personalInvalid = envVars.some((envVar) => !!envVar.key && validateEnvVarKey(envVar.key))
    const workspaceInvalid = newWorkspaceRows.some((row) => !!row.key && validateEnvVarKey(row.key))
    return personalInvalid || workspaceInvalid
  }, [envVars, newWorkspaceRows])

  const guard = useSettingsUnsavedGuard({
    isDirty: hasChanges,
    navigationBlocked: isListSaving,
    onDiscard: () => resetToSaved(),
  })

  useEffect(() => {
    if (hasChanges || isListSaving) return
    const acknowledged = acknowledgedPersonalRef.current
    if (acknowledged?.data === personalEnvData && acknowledged?.hasPersonal === hasPersonal) return
    acknowledgedPersonalRef.current = { data: personalEnvData, hasPersonal }

    const existingVars = Object.values(personalEnvData || {})
    const initialVars = [
      ...existingVars.map((envVar) => ({
        ...envVar,
        id: generateRowId(),
      })),
      ...(hasPersonal ? [createEmptyEnvVar()] : []),
    ]
    initialVarsRef.current = structuredClone(initialVars)
    setEnvVars(structuredClone(initialVars))
  }, [personalEnvData, hasPersonal, hasChanges, isListSaving])

  useEffect(() => {
    if (!variables || hasChanges || isListSaving || acknowledgedWorkspaceRef.current === variables)
      return
    acknowledgedWorkspaceRef.current = variables
    setWorkspaceDraft((current) => ({
      ...current,
      variables,
      saved: variables,
      unset: loadedUnset,
      alreadySet: new Set(),
    }))
  }, [variables, loadedUnset, hasChanges, isListSaving])

  const scrollToBottom = useCallback(() => {
    requestAnimationFrame(() => {
      scrollContainerRef.current?.scrollTo({
        top: scrollContainerRef.current.scrollHeight,
        behavior: 'smooth',
      })
    })
  }, [])

  const applyPendingCredentialCreateRequest = useCallback(
    (request: PendingCredentialCreateRequest) => {
      if (request.workspaceId !== workspaceId) return
      if (Date.now() - request.requestedAt > 15 * 60 * 1000) {
        clearPendingCredentialCreateRequest()
        return
      }

      const envKey = request.envKey || ''
      if (envKey) {
        setEnvVars((prev) => {
          const existing = prev.find((v) => v.key.toLowerCase() === envKey.toLowerCase())
          if (existing) return prev
          const nonEmpty = prev.filter((v) => v.key || v.value)
          return [...nonEmpty, { key: envKey, value: '', id: generateRowId() }]
        })
        scrollToBottom()
      }

      clearPendingCredentialCreateRequest()
    },
    [workspaceId, scrollToBottom]
  )

  useEffect(() => {
    if (!workspaceId) return
    const request = readPendingCredentialCreateRequest()
    if (!request) return
    applyPendingCredentialCreateRequest(request)
  }, [workspaceId, applyPendingCredentialCreateRequest])

  useEffect(() => {
    if (!workspaceId) return

    const handlePendingCreateRequest = (event: Event) => {
      const request = (event as CustomEvent<PendingCredentialCreateRequest>).detail
      if (!request) return
      applyPendingCredentialCreateRequest(request)
    }

    window.addEventListener(
      PENDING_CREDENTIAL_CREATE_REQUEST_EVENT,
      handlePendingCreateRequest as EventListener
    )

    return () => {
      window.removeEventListener(
        PENDING_CREDENTIAL_CREATE_REQUEST_EVENT,
        handlePendingCreateRequest as EventListener
      )
    }
  }, [workspaceId, applyPendingCredentialCreateRequest])

  const handleViewDetails = (envKey: string) => {
    const url = rowAccess?.get(envKey)?.detailsHref
    if (!url) return
    guard.guardBack(() => router.push(url))
  }

  const handleWorkspaceKeyRename = (currentKey: string, currentValue: string) => {
    const newKey = pendingKeyValue.trim()
    if (!renamingKey || renamingKey !== currentKey) return
    setRenamingKey(null)
    if (!newKey || newKey === currentKey) return
    if (validateEnvVarKey(newKey) || Object.hasOwn(workspaceVars, newKey)) {
      toast.error('Use a valid, unique secret name')
      return
    }

    setWorkspaceDraft((current) => {
      const next = { ...current.variables }
      delete next[currentKey]
      setRecordValue(next, newKey, currentValue)
      return { ...current, variables: next }
    })
  }

  const handleWorkspaceValueChange = (key: string, value: string) => {
    setWorkspaceDraft((current) => ({
      ...current,
      variables: { ...current.variables, [key]: value },
    }))
  }

  const handleDeleteWorkspaceVar = (key: string) => {
    setWorkspaceDraft((current) => {
      const next = { ...current.variables }
      delete next[key]
      return { ...current, variables: next }
    })
  }

  const updateNewWorkspaceRow = (index: number, field: 'key' | 'value', value: string) => {
    setWorkspaceDraft((current) => ({
      ...current,
      rows: updateEnvVarArray(current.rows, index, field, value),
    }))
  }

  const updateEnvVar = (index: number, field: 'key' | 'value', value: string) => {
    setEnvVars((prev) => updateEnvVarArray(prev, index, field, value))
  }

  const removeEnvVar = (index: number) => {
    setEnvVars((prev) => {
      const filtered = prev.filter((_, i) => i !== index)
      const hasTrailingEmpty =
        filtered.length > 0 &&
        !filtered[filtered.length - 1].key &&
        !filtered[filtered.length - 1].value
      return hasTrailingEmpty ? filtered : [...filtered, createEmptyEnvVar()]
    })
  }

  const handleSingleValuePaste = (text: string, index: number, inputType: 'key' | 'value') => {
    setEnvVars((prev) => {
      const newEnvVars = [...prev]
      newEnvVars[index] = { ...newEnvVars[index], [inputType]: text }
      return newEnvVars
    })
  }

  /**
   * Paste handler for personal env var rows.
   * Only prevents default when it actually handles the paste: KV patterns destructure into new rows,
   * plain values overwrite the field. Falls through to native paste if pattern is detected but all
   * values are empty (e.g. KEY=), avoiding silently swallowed input.
   */
  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>, index: number) => {
    const text = e.clipboardData.getData('text').trim()
    if (!text) return

    if (countPasteRows(text, MAX_ENV_PASTE_ROWS) > MAX_ENV_PASTE_ROWS) {
      e.preventDefault()
      toast.warning('Paste has too many secrets', {
        description: `Add up to ${MAX_ENV_PASTE_ROWS.toLocaleString()} rows at once.`,
      })
      return
    }

    const lines = text.split(/\r?\n/).filter((line) => line.trim())
    if (lines.length === 0) return

    const inputType = (e.target as HTMLInputElement).getAttribute('data-input-type') as
      | 'key'
      | 'value'

    if (inputType) {
      const hasValidEnvVarPattern = lines.some((line) => parseEnvVarLine(line) !== null)
      if (!hasValidEnvVarPattern) {
        e.preventDefault()
        handleSingleValuePaste(text, index, inputType)
        return
      }
    }

    const parsedVars = parseValidEnvVars(lines)
    if (parsedVars.length > 0) {
      e.preventDefault()
      setEnvVars((prev) => {
        const existingVars = prev.filter((v) => v.key || v.value)
        return [...existingVars, ...parsedVars, createEmptyEnvVar()]
      })
      scrollToBottom()
    }
  }

  /**
   * Paste handler for workspace new-row inputs.
   * Only prevents default when pasted text contains KEY=VALUE patterns; otherwise defers to
   * native browser paste so cursor/selection semantics are preserved for plain values.
   */
  const handleWorkspacePaste = (e: React.ClipboardEvent<HTMLInputElement>, _index: number) => {
    const text = e.clipboardData.getData('text').trim()
    if (!text) return

    if (countPasteRows(text, MAX_ENV_PASTE_ROWS) > MAX_ENV_PASTE_ROWS) {
      e.preventDefault()
      toast.warning('Paste has too many secrets', {
        description: `Add up to ${MAX_ENV_PASTE_ROWS.toLocaleString()} rows at once.`,
      })
      return
    }

    const lines = text.split(/\r?\n/).filter((line) => line.trim())
    if (lines.length === 0) return

    const inputType = (e.target as HTMLInputElement).getAttribute('data-input-type') as
      | 'key'
      | 'value'

    if (inputType) {
      const hasValidEnvVarPattern = lines.some((line) => parseEnvVarLine(line) !== null)
      if (!hasValidEnvVarPattern) return
    }

    const parsedVars = parseValidEnvVars(lines)
    if (parsedVars.length > 0) {
      e.preventDefault()
      setWorkspaceDraft((current) => {
        const existing = current.rows.filter((v) => v.key || v.value)
        return { ...current, rows: [...existing, ...parsedVars, createEmptyEnvVar()] }
      })
      scrollToBottom()
    }
  }

  const resetToSaved = () => {
    if (isListSaving) return
    setEnvVars(structuredClone(initialVarsRef.current))
    setWorkspaceDraft((current) => ({
      ...current,
      variables: current.saved,
      rows: [createEmptyEnvVar()],
      alreadySet: new Set(),
    }))
    setRenamingKey(null)
    setPendingKeyValue('')
  }

  const handleSave = async () => {
    if (isListSaving || hasIncompleteRows || hasConflicts || hasInvalidKeys) return

    const mergedWorkspaceVars = { ...workspaceVars }
    for (const row of newWorkspaceRows) {
      if (row.key && row.value) {
        setRecordValue(mergedWorkspaceVars, row.key, row.value)
      }
    }

    const validVariables = Object.fromEntries(
      envVars.filter((v) => v.key).map(({ key, value }) => [key, value])
    )
    // A loaded copy already taken in can be older than what was stored since, so it is not reused.
    const latestPersonalVariables =
      acknowledgedPersonalRef.current?.data === personalEnvData
        ? initialPersonalVariables
        : Object.fromEntries(
            Object.values(personalEnvData ?? {}).map(({ key, value }) => [key, value])
          )
    const personalVariablesToSave = applyVariableEdits(
      initialPersonalVariables,
      validVariables,
      latestPersonalVariables
    )

    const before = savedWorkspaceVars
    const after = mergedWorkspaceVars
    const toUpsert: Record<string, string> = {}
    const toDelete: string[] = []

    for (const [k, v] of Object.entries(after)) {
      if (!Object.hasOwn(before, k) || before[k] !== v) {
        setRecordValue(toUpsert, k, v)
      }
    }

    for (const k of Object.keys(before)) {
      if (!Object.hasOwn(after, k)) toDelete.push(k)
    }

    const personalChanged = (() => {
      const initialMap = new Map<string, string>()
      for (const v of initialVarsRef.current) {
        if (v.key) initialMap.set(v.key, v.value)
      }
      const currentKeys = Object.keys(validVariables)
      if (initialMap.size !== currentKeys.length) return true
      for (const [key, value] of Object.entries(validVariables)) {
        if (initialMap.get(key) !== value) return true
      }
      return false
    })()

    const workspaceChanged = Object.keys(toUpsert).length > 0 || toDelete.length > 0

    const settlePersonal = () => {
      if (personalChanged) acknowledgedPersonalRef.current = { data: personalEnvData, hasPersonal }
      const savedPersonalRows = Object.entries(personalVariablesToSave).map(([key, value]) => ({
        key,
        value,
        id: generateRowId(),
      }))
      initialVarsRef.current = structuredClone(savedPersonalRows)
      setEnvVars((current) => {
        const rowIds = new Map(current.map((row) => [row.key, row.id]))
        const currentVariables = Object.fromEntries(
          current.filter((row) => row.key).map(({ key, value }) => [key, value])
        )
        const rebasedVariables = applyVariableEdits(
          validVariables,
          currentVariables,
          personalVariablesToSave
        )
        const incompleteRows = current.filter(
          (row) => !row.key || (!row.value && validVariables[row.key] !== row.value)
        )
        const incompleteKeys = new Set(incompleteRows.map((row) => row.key).filter(Boolean))
        const rows = Object.entries(rebasedVariables)
          .filter(([key]) => !incompleteKeys.has(key))
          .map(([key, value]) => ({
            key,
            value,
            id: rowIds.get(key) ?? generateRowId(),
          }))
        return [...rows, ...incompleteRows]
      })
    }

    const settleWorkspace = (removed: string[]) => {
      const submittedRowIds = new Set(
        newWorkspaceRows.filter((row) => row.key && row.value).map((row) => row.id)
      )
      const loaded = variables === acknowledgedWorkspaceRef.current ? undefined : variables
      if (workspaceChanged) acknowledgedWorkspaceRef.current = variables
      setWorkspaceDraft((current) => {
        const draft = { ...current.variables }
        const rows: UIEnvironmentVariable[] = []
        for (const row of current.rows) {
          if (!submittedRowIds.has(row.id) || !row.key || !row.value) rows.push(row)
          // A later edit to the saved row of the same name wins over the row just submitted.
          else if (current.variables[row.key] === workspaceVars[row.key])
            setRecordValue(draft, row.key, row.value)
        }

        const saved = { ...current.saved }
        const unset = new Set(current.unset)
        // Adopt a newer copy, except for names just stored or still being edited.
        const keep = new Set([...Object.keys(toUpsert), ...removed, ...rows.map((row) => row.key)])
        if (loaded) {
          for (const name of new Set([...Object.keys(saved), ...Object.keys(loaded)])) {
            if (keep.has(name) || draft[name] !== saved[name]) continue
            for (const record of [draft, saved]) {
              if (Object.hasOwn(loaded, name)) setRecordValue(record, name, loaded[name])
              else delete record[name]
            }
            if (loadedUnset.has(name)) unset.add(name)
            else unset.delete(name)
          }
        }
        for (const [name, value] of Object.entries(toUpsert)) {
          setRecordValue(saved, name, value)
          unset.delete(name)
        }
        for (const name of removed) delete saved[name]

        return {
          variables: draft,
          saved,
          rows: rows.length > 0 ? rows : [createEmptyEnvVar()],
          unset,
          alreadySet: new Set(),
        }
      })
    }

    const expectUnset = Object.keys(toUpsert).filter(
      (key) => (!Object.hasOwn(before, key) || unsetKeys.has(key)) && !alreadySetKeys.has(key)
    )
    let upserted = false
    const [personalResult, workspaceResult] = await Promise.allSettled([
      personalChanged && personal?.save(personalVariablesToSave),
      workspaceChanged &&
        save({ upsert: toUpsert, remove: toDelete }, expectUnset, () => {
          upserted = true
        }),
    ])

    if (personalResult.status === 'fulfilled') settlePersonal()
    if (workspaceResult.status === 'fulfilled') settleWorkspace(toDelete)
    else if (upserted) settleWorkspace([])

    const errors = [personalResult, workspaceResult].flatMap((result): unknown[] =>
      result.status === 'rejected' ? [result.reason] : []
    )
    for (const error of errors) logger.error('Failed to save environment variables:', error)
    const refusal = errors.find((error) => getAlreadySetNames(error).length > 0)
    const failure = errors.find((error) => error !== refusal)
    if (failure) toast.error(getErrorMessage(failure, 'Failed to save secrets'))
    if (refusal) {
      setWorkspaceDraft((current) => ({
        ...current,
        alreadySet: new Set([...current.alreadySet, ...getAlreadySetNames(refusal)]),
      }))
      toast.error("Couldn't save workspace secrets", { description: getErrorMessage(refusal) })
    }
    if (errors.length === 0 && (personalChanged || workspaceChanged)) {
      toast.success('Secrets saved')
    }
  }

  const renderEnvVarRow = (envVar: UIEnvironmentVariable, originalIndex: number) => {
    const isConflicted = !!envVar.key && allWorkspaceKeys.has(envVar.key)
    const keyError = validateEnvVarKey(envVar.key)

    const hasContent = Boolean(envVar.key || envVar.value)

    return (
      <div className='contents'>
        <ChipInput
          data-input-type='key'
          error={Boolean(isConflicted || keyError)}
          value={envVar.key}
          onChange={(e) => updateEnvVar(originalIndex, 'key', e.target.value)}
          onPaste={(e) => handlePaste(e, originalIndex)}
          placeholder='API_KEY'
          name={`env_variable_name_${envVar.id || originalIndex}_${autofillSalt}`}
          autoComplete='off'
          autoCapitalize='off'
          spellCheck='false'
          readOnly
          onFocus={(e) => e.target.removeAttribute('readOnly')}
        />
        <div />
        <SecretValueField
          data-input-type='value'
          value={envVar.value}
          onChange={(next) => updateEnvVar(originalIndex, 'value', next)}
          onPaste={(e) => handlePaste(e, originalIndex)}
          unmasked={isConflicted}
          readOnly={isConflicted}
          placeholder={isConflicted ? 'Overridden by workspace' : 'Enter value'}
          name={`env_variable_value_${envVar.id || originalIndex}_${autofillSalt}`}
          className={cn(isConflicted && 'cursor-not-allowed opacity-50')}
        />
        {hasContent ? (
          <SecretRowMenu
            onCopyName={() => copyName(envVar.key)}
            onDelete={() => removeEnvVar(originalIndex)}
          />
        ) : (
          <div />
        )}
        {keyError && (
          <div
            className={cn(
              COL_SPAN_ALL,
              'mt-[-4px] text-[var(--text-error)] text-caption leading-tight'
            )}
          >
            {keyError}
          </div>
        )}
        {isConflicted && !keyError && (
          <div
            className={cn(
              COL_SPAN_ALL,
              'mt-[-4px] text-[var(--text-error)] text-caption leading-tight'
            )}
          >
            A workspace secret with the same name overrides this. Rename yours to use it.
          </div>
        )}
      </div>
    )
  }

  return (
    <>
      <div className='hidden' aria-hidden='true'>
        <input
          type='text'
          name='fakeusernameremembered'
          autoComplete='username'
          tabIndex={-1}
          readOnly
          aria-hidden='true'
        />
        <input
          type='password'
          name='fakepasswordremembered'
          autoComplete='current-password'
          tabIndex={-1}
          readOnly
          aria-hidden='true'
        />
        <input
          type='email'
          name='fakeemailremembered'
          autoComplete='email'
          tabIndex={-1}
          readOnly
          aria-hidden='true'
        />
      </div>

      <SettingsPanel
        {...(back
          ? {
              title: 'Generic Secrets',
              back: {
                text: back.text,
                icon: ArrowLeft,
                onSelect: () => guard.guardBack(() => router.push(back.href)),
              },
            }
          : { title: undefined, back: undefined })}
        scrollContainerRef={scrollContainerRef}
        search={{
          value: searchTerm,
          onChange: setSearchTerm,
          placeholder: 'Search secrets...',
        }}
        actions={saveDiscardActions({
          dirty: hasChanges,
          saving: isListSaving,
          onSave: handleSave,
          onDiscard: resetToSaved,
          saveDisabled: hasConflicts || hasInvalidKeys || hasIncompleteRows || isLoading,
          saveTooltip: hasConflicts
            ? 'Resolve all conflicts before saving'
            : hasInvalidKeys
              ? 'Fix invalid secret names before saving'
              : hasIncompleteRows
                ? 'Enter both a name and value for each secret'
                : undefined,
        })}
      >
        {!isLoading && (
          <div className='flex flex-col gap-7'>
            {(!searchTerm.trim() ||
              filteredWorkspaceEntries.length > 0 ||
              filteredNewWorkspaceRows.length > 0) && (
              <SettingsSection label={sectionLabel}>
                <div className={`${GRID_COLS} gap-y-2`}>
                  {(searchTerm.trim()
                    ? filteredWorkspaceEntries
                    : Object.entries(workspaceVars)
                  ).map(([key, value]) => {
                    const access = rowAccess?.get(key)
                    const isUnset = unsetKeys.has(key)
                    const canEditRow = canCreateWorkspaceSecret && (access?.canEdit ?? true)
                    const canRevealRow = isUnset || (access?.canReveal ?? true)
                    return (
                      <WorkspaceVariableRow
                        key={key}
                        envKey={key}
                        value={value}
                        renamingKey={renamingKey}
                        pendingKeyValue={pendingKeyValue}
                        hasCredential={Boolean(access?.detailsHref)}
                        canEdit={canEditRow}
                        canReveal={canRevealRow}
                        canRename={!isUnset && canCreateWorkspaceSecret && canEditRow}
                        alreadySet={alreadySetKeys.has(key) && value !== savedWorkspaceVars[key]}
                        onRenameStart={setRenamingKey}
                        onPendingKeyChange={setPendingKeyValue}
                        onRenameEnd={handleWorkspaceKeyRename}
                        onValueChange={handleWorkspaceValueChange}
                        onDelete={isUnset ? undefined : handleDeleteWorkspaceVar}
                        onViewDetails={access?.detailsHref ? handleViewDetails : undefined}
                        placeholder={
                          isUnset && !alreadySetKeys.has(key) ? 'No value yet' : undefined
                        }
                      />
                    )
                  })}
                  {canCreateWorkspaceSecret &&
                    (searchTerm.trim()
                      ? filteredNewWorkspaceRows
                      : newWorkspaceRows.map((row, index) => ({ row, originalIndex: index }))
                    ).map(({ row, originalIndex }) => (
                      <NewWorkspaceVariableRow
                        key={row.id || originalIndex}
                        envVar={row}
                        index={originalIndex}
                        alreadySet={alreadySetKeys.has(row.key)}
                        onUpdate={updateNewWorkspaceRow}
                        onPaste={handleWorkspacePaste}
                      />
                    ))}
                </div>
              </SettingsSection>
            )}

            {personal && (!searchTerm.trim() || filteredEnvVars.length > 0) && (
              <SettingsSection label='Personal'>
                <div className={`${GRID_COLS} gap-y-2`}>
                  {filteredEnvVars.map(({ envVar, originalIndex }) => (
                    <div key={envVar.id || originalIndex} className='contents'>
                      {renderEnvVarRow(envVar, originalIndex)}
                    </div>
                  ))}
                </div>
              </SettingsSection>
            )}
            {searchTerm.trim() &&
              filteredEnvVars.length === 0 &&
              filteredWorkspaceEntries.length === 0 &&
              filteredNewWorkspaceRows.length === 0 &&
              (envVars.length > 0 ||
                Object.keys(workspaceVars).length > 0 ||
                newWorkspaceRows.length > 0) && (
                <SettingsEmptyState variant='inline'>No secrets found</SettingsEmptyState>
              )}
          </div>
        )}
      </SettingsPanel>
    </>
  )
}
