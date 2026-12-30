'use client'

import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  ChipInput,
  cn,
  EmptyLine,
  type MenuAction,
  overflowTextFadeClass,
  RowActionsMenu,
  SearchField,
  toast,
  useIsOverflowing,
} from '@sim/emcn'
import { Eye } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { formatCount } from '@sim/utils/formatting'
import { countPasteRows } from '@sim/utils/paste'
import { useRouter } from 'next/navigation'
import { DetailsPage } from '@/components/details-header/details-header'
import { saveDiscardActions } from '@/components/settings/save-discard-actions'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { SettingsSection } from '@/components/settings/settings-section'
import { leaveToSettingsPage } from '@/components/settings/use-settings-browser-navigation'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import { AutofillDecoy } from '@/components/ui'
import { toastError } from '@/lib/api/client/error-toast'
import { setRecordValue } from '@/lib/core/utils/records'
import {
  clearPendingCredentialCreateRequest,
  PENDING_CREDENTIAL_CREATE_REQUEST_EVENT,
  type PendingCredentialCreateRequest,
  readPendingCredentialCreateRequest,
} from '@/lib/credentials/client-state'
import type { SecretChanges } from '@/lib/organization-secrets/validation'
import {
  copyIdAction,
  copyWithToast,
  deleteAction,
} from '@/app/workspace/[workspaceId]/components/row-actions'
import {
  LOCKED_SECRET_FIELD,
  SecretValueField,
} from '@/app/workspace/[workspaceId]/settings/components/secrets/components/secret-value-field'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { isValidEnvVarName } from '@/executor/constants'

const logger = createLogger('SecretsManager')

/**
 * One lane layout for every scope's grid, so names, values and menus line up between cards: a
 * 240px name, the value in the rest, and one fixed 32px menu slot. Below 520px the name stacks
 * over the value, 4px apart, and each pair sits 16px from the next (the grid's -12px top margin
 * cancels the first name's).
 */
const GRID_COLS =
  'grid grid-cols-[15rem_minmax(0,1fr)_2rem] items-center gap-x-3 gap-y-2 @max-[32.5rem]/section:-mt-3 @max-[32.5rem]/section:grid-cols-[minmax(0,1fr)_2rem] @max-[32.5rem]/section:gap-y-1'
const NAME_CELL = 'font-mono @max-[32.5rem]/section:col-span-2 @max-[32.5rem]/section:mt-3'
const ROW_MESSAGE = 'col-span-full -mt-1 text-caption leading-tight text-[var(--text-error)]'
const MAX_ENV_PASTE_ROWS = 10_000

/** Copies a secret's name and toasts the outcome. */
function copyName(key: string) {
  void copyWithToast(key, 'name')
}

interface SecretRowMenuProps {
  /** The secret's name, for the menu's accessible label. */
  name: string
  /** Copies the secret's name. */
  onCopyName: () => void
  /** Opens credential details; omit when the row has no backing credential. */
  onViewDetails?: () => void
  /** Deletes the secret (or clears the draft row); omit when the caller can't delete. */
  onDelete?: () => void
}

/** A secret row's one `⋯` menu, in the grid's fixed action slot. */
function SecretRowMenu({ name, onCopyName, onViewDetails, onDelete }: SecretRowMenuProps) {
  const actions: MenuAction[] = [
    ...(onViewDetails ? [{ label: 'View details', icon: Eye, onSelect: onViewDetails }] : []),
    copyIdAction(onCopyName, 'Copy name'),
    ...(onDelete ? [deleteAction(onDelete)] : []),
  ]
  return (
    <div className='flex justify-end'>
      <RowActionsMenu label={`Actions for ${name || 'secret'}`} actions={actions} />
    </div>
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
  onRenameStart: (key: string) => void
  onPendingKeyChange: (value: string) => void
  onRenameEnd: (key: string, value: string) => void
  onValueChange: (key: string, value: string) => void
  onDelete: (key: string) => void
  onViewDetails?: (envKey: string) => void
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
  onRenameStart,
  onPendingKeyChange,
  onRenameEnd,
  onValueChange,
  onDelete,
  onViewDetails,
}: WorkspaceVariableRowProps) {
  /**
   * Salts the generated `name` attributes so password managers can't match them
   * against a known field. `useId` is stable across SSR and hydration and across
   * re-renders — a fresh `generateShortId()` per render would patch six DOM
   * attributes on every keystroke, and a module-scope one would differ between
   * the server and browser bundles.
   */
  const autofillSalt = useId()
  const renaming = renamingKey === envKey
  const displayedKey = renaming ? pendingKeyValue : envKey
  /** A long name fades at the field's edge, but not while it is being edited. */
  const { ref: keyRef, isOverflowing: keyOverflows } =
    useIsOverflowing<HTMLInputElement>(displayedKey)

  return (
    <div className='contents'>
      <ChipInput
        ref={keyRef}
        className={cn(
          NAME_CELL,
          !canRename && 'cursor-text',
          !canEdit && LOCKED_SECRET_FIELD.field
        )}
        inputClassName={cn(
          !canEdit && LOCKED_SECRET_FIELD.text,
          keyOverflows && !renaming && overflowTextFadeClass
        )}
        value={displayedKey}
        onChange={(e) => {
          if (!renaming) onRenameStart(envKey)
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
      <SecretValueField
        value={value}
        onChange={(next) => onValueChange(envKey, next)}
        canEdit={canEdit}
        canReveal={canReveal}
        name={`workspace_env_value_${envKey}_${autofillSalt}`}
        className='font-mono'
      />
      <SecretRowMenu
        name={envKey}
        onCopyName={() => copyName(envKey)}
        onViewDetails={hasCredential && onViewDetails ? () => onViewDetails(envKey) : undefined}
        onDelete={canEdit ? () => onDelete(envKey) : undefined}
      />
    </div>
  )
}

interface NewWorkspaceVariableRowProps {
  envVar: UIEnvironmentVariable
  index: number
  onUpdate: (index: number, field: 'key' | 'value', value: string) => void
  onPaste?: (e: React.ClipboardEvent<HTMLInputElement>, index: number) => void
}

function NewWorkspaceVariableRow({
  envVar,
  index,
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
        className={NAME_CELL}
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
      <SecretValueField
        data-input-type='value'
        value={envVar.value}
        onChange={(next) => onUpdate(index, 'value', next)}
        onPaste={onPaste ? (e) => onPaste(e, index) : undefined}
        placeholder='sk-…'
        name={`new_workspace_value_${envVar.id || index}_${autofillSalt}`}
        className='font-mono'
      />
      {hasContent ? (
        <SecretRowMenu
          name={envVar.key}
          onCopyName={() => copyName(envVar.key)}
          onDelete={() => {
            onUpdate(index, 'key', '')
            onUpdate(index, 'value', '')
          }}
        />
      ) : (
        <div />
      )}
      {keyError && <div className={ROW_MESSAGE}>{keyError}</div>}
    </div>
  )
}

export interface SecretRowAccess {
  canEdit: boolean
  canReveal: boolean
  description?: string | null
  detailsHref?: string
}

/** The subject row of a member's own Generic secrets page, a details page under Connect. */
interface SecretsDetailsSubject {
  leading: ReactNode
  detail: string
}

interface SecretsEditorProps {
  /** Where Back goes; set, the editor is its own page titled Generic secrets. */
  backHref?: string
  /** With `backHref`, lays the page out as an integration's details page instead of settings. */
  details?: SecretsDetailsSubject
  sectionLabel: string
  variables?: Record<string, string>
  canCreate: boolean
  rowAccess?: ReadonlyMap<string, SecretRowAccess>
  personal?: {
    variables?: Record<string, { key: string; value: string }>
    save: (variables: Record<string, string>) => Promise<unknown>
  }
  save: (changes: SecretChanges) => Promise<unknown>
  isSaving: boolean
  /** Supports the existing workspace credential-picker deep link. */
  workspaceId?: string
}

export function SecretsEditor({
  backHref,
  details,
  sectionLabel,
  variables,
  canCreate: canCreateWorkspaceSecret,
  rowAccess,
  personal,
  save,
  isSaving: isListSaving,
  workspaceId,
}: SecretsEditorProps) {
  const autofillSalt = useId()
  const router = useRouter()
  const personalEnvData = personal?.variables
  const hasPersonal = Boolean(personal)
  /**
   * Both reads have succeeded. Until then nothing renders and Save is refused: a personal save
   * replaces the whole stored map, so saving over a read that never arrived would delete every
   * secret the editor never saw.
   */
  const isLoaded = variables !== undefined && (!hasPersonal || personalEnvData !== undefined)
  const [envVars, setEnvVars] = useState<UIEnvironmentVariable[]>([])
  const [workspaceDraft, setWorkspaceDraft] = useState<{
    variables: Record<string, string>
    rows: UIEnvironmentVariable[]
  }>(() => ({ variables: {}, rows: [createEmptyEnvVar()] }))
  const workspaceVars = workspaceDraft.variables
  const newWorkspaceRows = workspaceDraft.rows
  const [searchTerm, setSearchTerm] = useSettingsSearch()
  const [renamingKey, setRenamingKey] = useState<string | null>(null)
  const [pendingKeyValue, setPendingKeyValue] = useState<string>('')
  const initialWorkspaceVarsRef = useRef<Record<string, string>>({})
  const workspaceRowsRef = useRef<HTMLDivElement>(null)
  const personalRowsRef = useRef<HTMLDivElement>(null)
  const initialVarsRef = useRef<UIEnvironmentVariable[]>([])
  const acknowledgedPersonalRef = useRef<{
    data: typeof personalEnvData
    hasPersonal: boolean
  } | null>(null)
  const acknowledgedWorkspaceRef = useRef<typeof variables>(undefined)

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

  const allWorkspaceKeys = useMemo(() => {
    const keys = new Set(Object.keys(workspaceVars))
    for (const row of newWorkspaceRows) {
      if (row.key) keys.add(row.key)
    }
    return keys
  }, [workspaceVars, newWorkspaceRows])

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

    const before = initialWorkspaceVarsRef.current
    const after = workspaceVars
    const allKeys = new Set([...Object.keys(before), ...Object.keys(after)])

    if (Object.keys(before).length !== Object.keys(after).length) return true

    for (const key of allKeys) {
      if (before[key] !== after[key]) return true
    }

    if (newWorkspaceRows.some((row) => row.key || row.value)) return true
    if (renamingKey && pendingKeyValue !== renamingKey) return true

    return false
  }, [envVars, workspaceVars, newWorkspaceRows, renamingKey, pendingKeyValue])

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
    setWorkspaceDraft((current) => ({ ...current, variables }))
    initialWorkspaceVarsRef.current = variables
  }, [variables, hasChanges, isListSaving])

  /**
   * Brings the end of a list into view once rows appended to it have rendered: smoothly after
   * the person adds or pastes rows, instantly when the page opens with a row already requested.
   */
  const scrollToEnd = useCallback(
    (rows: RefObject<HTMLDivElement | null>, behavior: ScrollBehavior) => {
      requestAnimationFrame(() => {
        rows.current?.scrollIntoView({ behavior, block: 'end' })
      })
    },
    []
  )

  const applyPendingCredentialCreateRequest = useCallback(
    (request: PendingCredentialCreateRequest, behavior: ScrollBehavior) => {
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
        scrollToEnd(personalRowsRef, behavior)
      }

      clearPendingCredentialCreateRequest()
    },
    [workspaceId, scrollToEnd]
  )

  useEffect(() => {
    if (!workspaceId) return
    const request = readPendingCredentialCreateRequest()
    if (!request) return
    applyPendingCredentialCreateRequest(request, 'auto')
  }, [workspaceId, applyPendingCredentialCreateRequest])

  useEffect(() => {
    if (!workspaceId) return

    const handlePendingCreateRequest = (event: Event) => {
      const request = (event as CustomEvent<PendingCredentialCreateRequest>).detail
      if (!request) return
      applyPendingCredentialCreateRequest(request, 'smooth')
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
      toast.error("Couldn't rename secret", { description: 'Use a valid, unique name' })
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
        description: `Keep this under ${formatCount(MAX_ENV_PASTE_ROWS)} rows`,
      })
      return
    }

    const lines = text.split(/\r?\n/).filter((line) => line.trim())
    if (lines.length === 0) return

    const inputType = (e.target as HTMLInputElement).getAttribute('data-input-type') as
      'key' | 'value'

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
      scrollToEnd(personalRowsRef, 'smooth')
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
        description: `Keep this under ${formatCount(MAX_ENV_PASTE_ROWS)} rows`,
      })
      return
    }

    const lines = text.split(/\r?\n/).filter((line) => line.trim())
    if (lines.length === 0) return

    const inputType = (e.target as HTMLInputElement).getAttribute('data-input-type') as
      'key' | 'value'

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
      scrollToEnd(workspaceRowsRef, 'smooth')
    }
  }

  const resetToSaved = () => {
    if (isListSaving) return
    setEnvVars(structuredClone(initialVarsRef.current))
    setWorkspaceDraft({
      variables: { ...initialWorkspaceVarsRef.current },
      rows: [createEmptyEnvVar()],
    })
    setRenamingKey(null)
    setPendingKeyValue('')
  }

  const handleSave = async () => {
    if (!isLoaded || isListSaving || hasIncompleteRows || hasConflicts || hasInvalidKeys) return

    const mutations: Promise<unknown>[] = []

    const mergedWorkspaceVars = { ...workspaceVars }
    for (const row of newWorkspaceRows) {
      if (row.key && row.value) {
        setRecordValue(mergedWorkspaceVars, row.key, row.value)
      }
    }

    const validVariables = Object.fromEntries(
      envVars.filter((v) => v.key).map(({ key, value }) => [key, value])
    )
    const latestPersonalVariables = Object.fromEntries(
      Object.values(personalEnvData ?? {}).map(({ key, value }) => [key, value])
    )
    const personalVariablesToSave = applyVariableEdits(
      initialPersonalVariables,
      validVariables,
      latestPersonalVariables
    )

    const before = initialWorkspaceVarsRef.current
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

    if (personalChanged && personal) {
      mutations.push(personal.save(personalVariablesToSave))
    }
    if (workspaceChanged) {
      mutations.push(save({ upsert: toUpsert, remove: toDelete }))
    }

    try {
      const results = await Promise.allSettled(mutations)
      const firstFailure = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')
      if (firstFailure) throw firstFailure.reason

      if (personalChanged) acknowledgedPersonalRef.current = { data: personalEnvData, hasPersonal }
      if (workspaceChanged) acknowledgedWorkspaceRef.current = variables
      const savedWorkspaceVars = applyVariableEdits(
        before,
        mergedWorkspaceVars,
        variables ?? before
      )
      initialWorkspaceVarsRef.current = savedWorkspaceVars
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

      const submittedRows = new Map(
        newWorkspaceRows.filter((row) => row.key && row.value).map((row) => [row.id, row])
      )
      setWorkspaceDraft((current) => {
        const variables = { ...savedWorkspaceVars }
        for (const submitted of submittedRows.values()) {
          if (Object.hasOwn(workspaceVars, submitted.key))
            setRecordValue(variables, submitted.key, workspaceVars[submitted.key])
          else delete variables[submitted.key]
        }
        const rows: UIEnvironmentVariable[] = []
        for (const row of current.rows) {
          if (submittedRows.has(row.id) && row.key && row.value)
            setRecordValue(variables, row.key, row.value)
          else rows.push(row)
        }
        return {
          variables: applyVariableEdits(workspaceVars, current.variables, variables),
          rows: rows.length > 0 ? rows : [createEmptyEnvVar()],
        }
      })
      if (mutations.length > 0) {
        toast.success('Secrets saved')
      }
    } catch (error) {
      logger.error('Failed to save environment variables:', error)
      toastError("Couldn't save secrets", error)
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
          className={NAME_CELL}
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
        <SecretValueField
          data-input-type='value'
          value={envVar.value}
          onChange={(next) => updateEnvVar(originalIndex, 'value', next)}
          onPaste={(e) => handlePaste(e, originalIndex)}
          unmasked={isConflicted}
          readOnly={isConflicted}
          placeholder={isConflicted ? 'Overridden by workspace' : 'sk-…'}
          name={`env_variable_value_${envVar.id || originalIndex}_${autofillSalt}`}
          className={cn('font-mono', isConflicted && 'cursor-not-allowed')}
        />
        {hasContent ? (
          <SecretRowMenu
            name={envVar.key}
            onCopyName={() => copyName(envVar.key)}
            onDelete={() => removeEnvVar(originalIndex)}
          />
        ) : (
          <div />
        )}
        {keyError && <div className={ROW_MESSAGE}>{keyError}</div>}
        {isConflicted && !keyError && (
          <div className={ROW_MESSAGE}>
            A workspace secret with the same name overrides this. Rename yours to use it.
          </div>
        )}
      </div>
    )
  }

  const actions = saveDiscardActions({
    dirty: hasChanges,
    saving: isListSaving,
    onSave: handleSave,
    onDiscard: resetToSaved,
    saveDisabled: !isLoaded || hasConflicts || hasInvalidKeys || hasIncompleteRows,
    saveDisabledReason: hasConflicts
      ? 'Resolve all conflicts before saving'
      : hasInvalidKeys
        ? 'Fix invalid secret names before saving'
        : hasIncompleteRows
          ? 'Enter both a name and value for each secret'
          : undefined,
  })
  const searchPlaceholder = 'Search secrets…'
  const content = isLoaded && (
    <>
      {(!searchTerm.trim() ||
        filteredWorkspaceEntries.length > 0 ||
        filteredNewWorkspaceRows.length > 0) && (
        <SettingsSection label={details ? undefined : sectionLabel}>
          <div ref={workspaceRowsRef} className={GRID_COLS}>
            {(searchTerm.trim() ? filteredWorkspaceEntries : Object.entries(workspaceVars)).map(
              ([key, value]) => {
                const access = rowAccess?.get(key)
                const canEditRow = canCreateWorkspaceSecret && (access?.canEdit ?? true)
                const canRevealRow = access?.canReveal ?? true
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
                    canRename={canCreateWorkspaceSecret && canEditRow}
                    onRenameStart={setRenamingKey}
                    onPendingKeyChange={setPendingKeyValue}
                    onRenameEnd={handleWorkspaceKeyRename}
                    onValueChange={handleWorkspaceValueChange}
                    onDelete={handleDeleteWorkspaceVar}
                    onViewDetails={access?.detailsHref ? handleViewDetails : undefined}
                  />
                )
              }
            )}
            {canCreateWorkspaceSecret &&
              (searchTerm.trim()
                ? filteredNewWorkspaceRows
                : newWorkspaceRows.map((row, index) => ({ row, originalIndex: index }))
              ).map(({ row, originalIndex }) => (
                <NewWorkspaceVariableRow
                  key={row.id || originalIndex}
                  envVar={row}
                  index={originalIndex}
                  onUpdate={updateNewWorkspaceRow}
                  onPaste={handleWorkspacePaste}
                />
              ))}
          </div>
        </SettingsSection>
      )}

      {personal && (!searchTerm.trim() || filteredEnvVars.length > 0) && (
        <SettingsSection label='Personal'>
          <div ref={personalRowsRef} className={GRID_COLS}>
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
          newWorkspaceRows.length > 0) && <EmptyLine>No matching secrets</EmptyLine>}
    </>
  )

  if (backHref && details) {
    return (
      <>
        <AutofillDecoy />
        <DetailsPage
          backHref={backHref}
          onBack={(event) => {
            event.preventDefault()
            guard.guardBack(() => router.push(backHref))
          }}
          subject={{ title: 'Generic secrets', ...details, actions }}
        >
          <SearchField
            value={searchTerm}
            onChange={setSearchTerm}
            placeholder={searchPlaceholder}
          />
          {content}
        </DetailsPage>
      </>
    )
  }

  return (
    <>
      <AutofillDecoy />

      <SettingsPanel
        {...(backHref
          ? {
              title: 'Generic secrets',
              back: { onSelect: () => leaveToSettingsPage(router, backHref) },
            }
          : { title: undefined, back: undefined })}
        search={{
          value: searchTerm,
          onChange: setSearchTerm,
          placeholder: searchPlaceholder,
        }}
        actions={actions}
      >
        {content}
      </SettingsPanel>
    </>
  )
}
