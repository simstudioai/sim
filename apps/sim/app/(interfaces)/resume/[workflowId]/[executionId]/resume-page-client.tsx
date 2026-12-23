'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AuthButton, AuthStatusContent } from '@sim/auth-ui'
import {
  ActivityRow,
  Badge,
  Chip,
  chipContentIconClass,
  ChipDropdown,
  ChipInput,
  ChipTextarea,
  cn,
  Code,
  EmptyLine,
  Label,
  pageHeadingClassName,
  Section,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@sim/emcn'
import { RefreshCw } from '@sim/emcn/icons'
import { formatDateTime } from '@sim/utils/formatting'
import { useQueryClient } from '@tanstack/react-query'
import { useRouter } from 'next/navigation'
import { ResourceLoadError } from '@/components/resource-states'
import { SETTINGS_FRAME_ATTRIBUTE } from '@/components/settings/settings-frame'
import { LoadingStatus } from '@/components/ui/loading-status'
import { isApiClientError, isBlockingQueryError } from '@/lib/api/client/errors'
import { AuthShell } from '@/app/(auth)/components'
import { ResumeExecutionUnavailable } from '@/app/(interfaces)/resume/[workflowId]/[executionId]/resume-execution-unavailable'
import { ResumeFrame } from '@/app/(interfaces)/resume/[workflowId]/[executionId]/resume-frame'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import {
  type PauseContextDetail,
  type PausedExecutionDetail,
  type PausePointWithQueue,
  resumeKeys,
  usePauseContextDetail,
  useResumeContext,
  useResumeExecutionDetail,
} from '@/hooks/queries/resume-execution'

interface NormalizedInputField {
  id: string
  name: string
  label: string
  type: string
  description?: string
  placeholder?: string
  value?: any
  required?: boolean
  options?: any[]
  rows?: number
}

interface ResponseStructureRow {
  id: string
  name: string
  type: string
  value: any
}

interface ResumeExecutionPageProps {
  params: { workflowId: string; executionId: string }
  initialContextId?: string | null
}

const STATUS_BADGE_VARIANT: Record<string, 'orange' | 'blue' | 'green' | 'red' | 'gray'> = {
  paused: 'orange',
  queued: 'blue',
  resuming: 'blue',
  resumed: 'green',
  failed: 'red',
}

export function selectInitialResumeContextId(
  pausePoints: PausePointWithQueue[],
  requestedContextId?: string | null
): string | undefined {
  if (
    requestedContextId &&
    pausePoints.some((pausePoint) => pausePoint.contextId === requestedContextId)
  ) {
    return requestedContextId
  }
  return (
    pausePoints.find((pausePoint) => pausePoint.resumeStatus === 'paused')?.contextId ??
    pausePoints[0]?.contextId
  )
}

function formatDate(value: string | null): string {
  if (!value) return '—'
  try {
    return formatDateTime(new Date(value))
  } catch {
    return value
  }
}

function getStatusLabel(status: string): string {
  if (!status) return 'Unknown'
  return status.charAt(0).toUpperCase() + status.slice(1)
}

function StatusBadge({ status }: { status: string }) {
  return <Badge variant={STATUS_BADGE_VARIANT[status] ?? 'gray'}>{getStatusLabel(status)}</Badge>
}

const DISPLAY_VALUE_PREVIEW_MAX_CHARS = 5000

function truncateForPreview(text: string): { text: string; truncated: boolean } {
  if (text.length <= DISPLAY_VALUE_PREVIEW_MAX_CHARS) return { text, truncated: false }
  return { text: text.slice(0, DISPLAY_VALUE_PREVIEW_MAX_CHARS), truncated: true }
}

function renderStructuredValuePreview(value: unknown) {
  if (value === null || value === undefined || value === '') {
    return <span className='text-caption text-[var(--text-muted)]'>—</span>
  }

  if (typeof value === 'object') {
    const prettyPrinted = JSON.stringify(value, null, 2)
    const { text, truncated } = truncateForPreview(prettyPrinted)
    return (
      <div className='min-w-55'>
        <Code.Viewer
          code={truncated ? `${text}\n…` : text}
          language='json'
          wrapText
          className='max-h-55'
        />
        {truncated && (
          <p className='mt-1 text-caption text-[var(--text-muted)]'>
            Showing {DISPLAY_VALUE_PREVIEW_MAX_CHARS.toLocaleString()} of{' '}
            {prettyPrinted.length.toLocaleString()} characters.
          </p>
        )}
      </div>
    )
  }

  const { text: stringValue, truncated } = truncateForPreview(String(value))
  return (
    <div className='max-w-full'>
      <div className='inline-flex max-w-full rounded-md border border-[var(--border)] bg-[var(--surface-5)] px-2 py-1 font-mono text-caption leading-4 [word-break:break-word] [white-space:pre-wrap] text-[var(--text-primary)]'>
        {truncated ? `${stringValue}…` : stringValue}
      </div>
      {truncated && (
        <p className='mt-1 text-caption text-[var(--text-muted)]'>
          Showing {DISPLAY_VALUE_PREVIEW_MAX_CHARS.toLocaleString()} of{' '}
          {String(value).length.toLocaleString()} characters.
        </p>
      )}
    </div>
  )
}

export default function ResumeExecutionPage({
  params,
  initialContextId,
}: ResumeExecutionPageProps) {
  const { workflowId, executionId } = params
  const router = useRouter()
  const queryClient = useQueryClient()

  const executionQuery = useResumeExecutionDetail(workflowId, executionId)
  const {
    error: executionLoadError,
    isLoading: loadingExecution,
    isFetching: refreshingExecution,
    refetch: refetchExecutionDetail,
  } = executionQuery
  const executionBlocked = isBlockingQueryError(executionQuery)
  const executionDetail = executionBlocked ? undefined : executionQuery.data
  const pausePoints = executionDetail?.pausePoints ?? []

  const defaultContextId = executionDetail
    ? selectInitialResumeContextId(pausePoints, initialContextId)
    : undefined
  const [selectedContextIdOverride, setSelectedContextIdOverride] = useState<
    string | null | undefined
  >(undefined)
  const selectedContextId =
    selectedContextIdOverride === undefined ? (defaultContextId ?? null) : selectedContextIdOverride

  const pauseDetailQuery = usePauseContextDetail(
    workflowId,
    executionId,
    selectedContextId ?? undefined
  )
  const {
    error: detailLoadError,
    isLoading: loadingDetail,
    isFetching: fetchingDetail,
    refetch: refetchDetail,
  } = pauseDetailQuery
  const selectedDetail = isBlockingQueryError(pauseDetailQuery) ? undefined : pauseDetailQuery.data
  const selectedStatus: PausePointWithQueue['resumeStatus'] =
    selectedDetail?.pausePoint.resumeStatus ?? 'paused'
  const queuePosition = selectedDetail?.pausePoint.queuePosition
  const resumeInputsRef = useRef<Record<string, string>>({})
  const [resumeInput, setResumeInput] = useState('')
  const formValuesByContextRef = useRef<Record<string, Record<string, string>>>({})
  const [formValues, setFormValues] = useState<Record<string, string>>({})
  const [formErrors, setFormErrors] = useState<Record<string, string>>({})
  const [loadingAction, setLoadingAction] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const resumeMutation = useResumeContext()

  const executionErrorStatus = isApiClientError(executionLoadError)
    ? executionLoadError.status
    : null

  useEffect(() => {
    if (executionErrorStatus !== 401) return
    const resumePath = `/resume/${encodeURIComponent(workflowId)}/${encodeURIComponent(executionId)}${
      initialContextId ? `?${new URLSearchParams({ contextId: initialContextId })}` : ''
    }`
    router.replace(`/login?callbackUrl=${encodeURIComponent(resumePath)}`)
  }, [executionErrorStatus, executionId, initialContextId, router, workflowId])

  const normalizeInputFormatFields = useCallback((raw: any): NormalizedInputField[] => {
    if (!Array.isArray(raw)) return []
    return raw
      .map((field: any, index: number) => {
        if (!field || typeof field !== 'object') return null
        const name = typeof field.name === 'string' ? field.name.trim() : ''
        if (!name) return null
        return {
          id: typeof field.id === 'string' && field.id.length > 0 ? field.id : `field_${index}`,
          name,
          label:
            typeof field.label === 'string' && field.label.trim().length > 0
              ? field.label.trim()
              : name,
          type:
            typeof field.type === 'string' && field.type.trim().length > 0 ? field.type : 'string',
          description:
            typeof field.description === 'string' && field.description.trim().length > 0
              ? field.description.trim()
              : undefined,
          placeholder:
            typeof field.placeholder === 'string' && field.placeholder.trim().length > 0
              ? field.placeholder.trim()
              : undefined,
          value: field.value,
          required: field.required === true,
          options: Array.isArray(field.options) ? field.options : undefined,
          rows: typeof field.rows === 'number' ? field.rows : undefined,
        } as NormalizedInputField
      })
      .filter((field): field is NormalizedInputField => field !== null)
  }, [])

  const formatValueForInputField = useCallback(
    (field: NormalizedInputField, value: any): string => {
      if (value === undefined || value === null) return ''
      switch (field.type) {
        case 'boolean':
          if (typeof value === 'boolean') return value ? 'true' : 'false'
          if (typeof value === 'string') {
            const normalized = value.trim().toLowerCase()
            if (normalized === 'true' || normalized === 'false') return normalized
          }
          return ''
        case 'number':
          if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
          if (typeof value === 'string') return value
          return ''
        case 'array':
        case 'object':
        case 'files':
          if (typeof value === 'string') return value
          try {
            return JSON.stringify(value, null, 2)
          } catch {
            return ''
          }
        default:
          return typeof value === 'string' ? value : JSON.stringify(value)
      }
    },
    []
  )

  const buildInitialFormValues = useCallback(
    (fields: NormalizedInputField[], submission?: Record<string, any>) => {
      const initial: Record<string, string> = {}
      for (const field of fields) {
        const candidate =
          submission && Object.hasOwn(submission, field.name) ? submission[field.name] : field.value
        initial[field.name] = formatValueForInputField(field, candidate)
      }
      return initial
    },
    [formatValueForInputField]
  )

  const parseFormValue = useCallback(
    (field: NormalizedInputField, rawValue: string): { value: any; error?: string } => {
      const value = rawValue ?? ''
      switch (field.type) {
        case 'number': {
          if (!value.trim()) return { value: null }
          const numericValue = Number(value)
          if (Number.isNaN(numericValue)) return { value: null, error: 'Enter a valid number.' }
          return { value: numericValue }
        }
        case 'boolean': {
          if (value === 'true') return { value: true }
          if (value === 'false') return { value: false }
          if (!value) return { value: null }
          return { value: null, error: 'Select true or false.' }
        }
        case 'array':
        case 'object':
        case 'files': {
          if (!value.trim()) {
            if (field.type === 'array') return { value: [] }
            return { value: {} }
          }
          try {
            return { value: JSON.parse(value) }
          } catch {
            return { value: null, error: 'Enter valid JSON.' }
          }
        }
        default:
          return { value }
      }
    },
    []
  )

  const handleFormFieldChange = useCallback(
    (fieldName: string, newValue: string) => {
      if (!selectedContextId) return
      const updated = {
        ...formValuesByContextRef.current[selectedContextId],
        [fieldName]: newValue,
      }
      formValuesByContextRef.current[selectedContextId] = updated
      setFormValues(updated)
      setFormErrors((prev) => {
        if (!prev[fieldName]) return prev
        const { [fieldName]: _, ...rest } = prev
        return rest
      })
    },
    [selectedContextId]
  )

  const renderFieldInput = useCallback(
    (field: NormalizedInputField) => {
      const value = formValues[field.name] ?? ''
      switch (field.type) {
        case 'boolean': {
          const selectValue = value === 'true' || value === 'false' ? value : '__unset__'
          return (
            <ChipDropdown
              value={selectValue}
              onChange={(val) => handleFormFieldChange(field.name, val)}
              placeholder={field.required ? 'Select true or false' : 'Select…'}
              options={[
                ...(field.required ? [] : [{ label: 'Not set', value: '__unset__' }]),
                { label: 'True', value: 'true' },
                { label: 'False', value: 'false' },
              ]}
              matchTriggerWidth={false}
            />
          )
        }
        case 'number':
          return (
            <ChipInput
              type='number'
              value={value}
              onChange={(e) => handleFormFieldChange(field.name, e.target.value)}
              placeholder={field.placeholder}
              error={Boolean(formErrors[field.name])}
            />
          )
        case 'array':
        case 'object':
        case 'files':
          return (
            <ChipTextarea
              value={value}
              onChange={(e) => handleFormFieldChange(field.name, e.target.value)}
              placeholder={field.placeholder ?? (field.type === 'array' ? '[...]' : '{...}')}
              rows={5}
              error={Boolean(formErrors[field.name])}
            />
          )
        default: {
          if (field.rows !== undefined && field.rows > 3) {
            return (
              <ChipTextarea
                value={value}
                onChange={(e) => handleFormFieldChange(field.name, e.target.value)}
                placeholder={field.placeholder}
                rows={5}
                error={Boolean(formErrors[field.name])}
              />
            )
          }
          return (
            <ChipInput
              value={value}
              onChange={(e) => handleFormFieldChange(field.name, e.target.value)}
              placeholder={field.placeholder}
              error={Boolean(formErrors[field.name])}
            />
          )
        }
      }
    },
    [formValues, formErrors, handleFormFieldChange]
  )

  const renderDisabledFieldInput = useCallback(
    (field: NormalizedInputField, resumedValues: Record<string, any>) => {
      const rawValue = resumedValues[field.name]
      const value =
        rawValue !== undefined
          ? typeof rawValue === 'object'
            ? JSON.stringify(rawValue)
            : String(rawValue)
          : ''
      switch (field.type) {
        case 'boolean': {
          const displayValue = rawValue === true ? 'True' : rawValue === false ? 'False' : 'Not set'
          return <ChipInput value={displayValue} disabled />
        }
        case 'number':
          return <ChipInput type='number' value={value} disabled />
        case 'array':
        case 'object':
        case 'files':
          return <ChipTextarea value={value} viewOnly rows={5} />
        default: {
          if (field.rows !== undefined && field.rows > 3) {
            return <ChipTextarea value={value} viewOnly rows={5} />
          }
          return <ChipInput value={value} disabled />
        }
      }
    },
    []
  )

  const selectedOperation = selectedDetail?.pausePoint.response?.data?.operation || 'human'
  const isHumanMode = selectedOperation === 'human'

  const inputFormatFields = useMemo(
    () => normalizeInputFormatFields(selectedDetail?.pausePoint.response?.data?.inputFormat),
    [normalizeInputFormatFields, selectedDetail]
  )
  const hasInputFormat = inputFormatFields.length > 0

  const responseStructureRows = useMemo<ResponseStructureRow[]>(() => {
    const raw = selectedDetail?.pausePoint.response?.data?.responseStructure
    if (!Array.isArray(raw)) return []
    return raw
      .map((entry: any, index: number) => {
        if (!entry || typeof entry !== 'object') return null
        const name =
          typeof entry.name === 'string' && entry.name.length > 0 ? entry.name : `field_${index}`
        const type =
          typeof entry.type === 'string' && entry.type.length > 0
            ? entry.type
            : Array.isArray(entry.value)
              ? 'array'
              : typeof entry.value
        return {
          id: entry.id ?? `${name}_${index}`,
          name,
          type,
          value: entry.value,
        } as ResponseStructureRow
      })
      .filter((row): row is ResponseStructureRow => row !== null)
  }, [selectedDetail])

  const seedFormFromDetail = useCallback(
    (detail: PauseContextDetail) => {
      const responseData = detail.pausePoint.response?.data ?? {}
      const operation = responseData.operation || 'human'
      const fetchedInputFields = normalizeInputFormatFields(responseData.inputFormat)
      const submission =
        responseData &&
        typeof responseData.submission === 'object' &&
        !Array.isArray(responseData.submission)
          ? (responseData.submission as Record<string, any>)
          : undefined
      if (operation === 'human' && fetchedInputFields.length > 0) {
        const baseValues = buildInitialFormValues(fetchedInputFields, submission)
        const existingValues = formValuesByContextRef.current[detail.pausePoint.contextId]
        const mergedValues = existingValues ? { ...baseValues, ...existingValues } : baseValues
        formValuesByContextRef.current[detail.pausePoint.contextId] = mergedValues
        setFormValues(mergedValues)
        setFormErrors({})
        if (resumeInputsRef.current[detail.pausePoint.contextId] !== undefined) {
          delete resumeInputsRef.current[detail.pausePoint.contextId]
        }
        setResumeInput('')
      } else {
        const initialValue =
          typeof responseData === 'string'
            ? responseData
            : JSON.stringify(responseData ?? {}, null, 2)
        if (resumeInputsRef.current[detail.pausePoint.contextId] !== undefined) {
          setResumeInput(resumeInputsRef.current[detail.pausePoint.contextId])
        } else {
          setResumeInput(initialValue)
          resumeInputsRef.current = {
            ...resumeInputsRef.current,
            [detail.pausePoint.contextId]: initialValue,
          }
        }
        setFormValues({})
        setFormErrors({})
      }
    },
    [normalizeInputFormatFields, buildInitialFormValues]
  )

  useEffect(() => {
    if (!selectedDetail) return
    seedFormFromDetail(selectedDetail)
  }, [selectedDetail, seedFormFromDetail])

  const handleRefreshExecution = useCallback(async () => {
    const { data } = await refetchExecutionDetail()
    if (!selectedContextId) {
      const firstPaused =
        data?.pausePoints.find((point) => point.resumeStatus === 'paused')?.contextId ?? null
      setSelectedContextIdOverride(firstPaused)
    }
  }, [refetchExecutionDetail, selectedContextId])

  const handleResume = useCallback(async () => {
    if (!selectedContextId || !selectedDetail) {
      setError('No pause point is selected. Refresh and try again.')
      return
    }
    setLoadingAction(true)
    setError(null)
    setMessage(null)
    let resumePayload: any
    try {
      if (isHumanMode && hasInputFormat) {
        const errors: Record<string, string> = {}
        const submission: Record<string, any> = {}
        for (const field of inputFormatFields) {
          const rawValue = formValues[field.name] ?? ''
          const hasValue =
            field.type === 'boolean'
              ? rawValue === 'true' || rawValue === 'false'
              : rawValue.trim().length > 0 && rawValue !== '__unset__'
          if (!hasValue || rawValue === '__unset__') {
            if (field.required) errors[field.name] = 'This field is required.'
            continue
          }
          const { value, error: parseError } = parseFormValue(field, rawValue)
          if (parseError) {
            errors[field.name] = parseError
            continue
          }
          if (value !== undefined) submission[field.name] = value
        }
        if (Object.keys(errors).length > 0) {
          setFormErrors(errors)
          setError('Fix the highlighted fields before resuming.')
          setLoadingAction(false)
          return
        }
        setFormErrors({})
        resumePayload = { submission }
      } else {
        let parsedInput: any
        if (resumeInput && resumeInput.trim().length > 0) {
          try {
            parsedInput = JSON.parse(resumeInput)
          } catch {
            setError('Resume input must be valid JSON.')
            setLoadingAction(false)
            return
          }
        }
        resumePayload = parsedInput
      }
    } catch (err: any) {
      setError(err?.message || "Couldn't resume execution.")
      setLoadingAction(false)
      return
    }
    try {
      const { ok, payload } = await resumeMutation.mutateAsync({
        workflowId,
        executionId,
        contextId: selectedContextId,
        input: resumePayload,
      })
      if (!ok) {
        setError(payload.error || "Couldn't resume execution.")
        return
      }
      const nextStatus = payload.status === 'queued' ? 'queued' : 'resuming'
      const nextQueuePosition = payload.queuePosition ?? null
      const fallbackContextId =
        executionDetail?.pausePoints.find(
          (point) => point.contextId !== selectedContextId && point.resumeStatus === 'paused'
        )?.contextId ?? null
      queryClient.setQueryData<PausedExecutionDetail>(
        resumeKeys.execution(workflowId, executionId),
        (prev) => {
          if (!prev) return prev
          return {
            ...prev,
            pausePoints: prev.pausePoints.map((point) =>
              point.contextId === selectedContextId
                ? { ...point, resumeStatus: nextStatus, queuePosition: nextQueuePosition }
                : point
            ),
          }
        }
      )
      queryClient.setQueryData<PauseContextDetail | null>(
        resumeKeys.context(workflowId, executionId, selectedContextId),
        (prev) => {
          if (!prev || prev.pausePoint.contextId !== selectedContextId) return prev
          return {
            ...prev,
            pausePoint: {
              ...prev.pausePoint,
              resumeStatus: nextStatus,
              queuePosition: nextQueuePosition,
            },
          }
        }
      )
      setSelectedContextIdOverride((override) => {
        const currentContextId = override === undefined ? (defaultContextId ?? null) : override
        return currentContextId !== selectedContextId ? override : fallbackContextId
      })
      setMessage(payload.status === 'queued' ? 'Resume queued.' : 'Resume started.')
    } catch (err: any) {
      setError(err.message || "Couldn't resume execution.")
    } finally {
      setLoadingAction(false)
    }
  }, [
    workflowId,
    executionId,
    selectedContextId,
    isHumanMode,
    hasInputFormat,
    inputFormatFields,
    formValues,
    parseFormValue,
    resumeInput,
    selectedDetail,
    executionDetail,
    queryClient,
  ])

  const isFormComplete = useMemo(() => {
    if (!isHumanMode || !hasInputFormat) return true
    return inputFormatFields.every((field) => {
      const rawValue = formValues[field.name] ?? ''
      if (field.type === 'boolean') {
        if (field.required) return rawValue === 'true' || rawValue === 'false'
        return rawValue === '' || rawValue === 'true' || rawValue === 'false'
      }
      if (!field.required) return true
      return rawValue.trim().length > 0
    })
  }, [isHumanMode, hasInputFormat, inputFormatFields, formValues])

  const resumeDisabled =
    loadingAction ||
    selectedStatus === 'resumed' ||
    selectedStatus === 'failed' ||
    selectedStatus === 'resuming' ||
    selectedStatus === 'queued' ||
    (isHumanMode && hasInputFormat && (!isFormComplete || Object.keys(formErrors).length > 0))

  const getBlockName = (pause: PausePointWithQueue) => pause.blockName || 'Human'

  if (loadingExecution) {
    return (
      <ResumeFrame>
        <div className='flex flex-1 p-6'>
          <LoadingStatus>Loading execution…</LoadingStatus>
        </div>
      </ResumeFrame>
    )
  }

  if (executionBlocked) {
    if (executionErrorStatus === 401) {
      return (
        <ResumeFrame>
          <div className='flex flex-1 p-6'>
            <LoadingStatus>Redirecting to sign in…</LoadingStatus>
          </div>
        </ResumeFrame>
      )
    }
    if (executionErrorStatus === 403 || executionErrorStatus === 404) {
      return <ResumeExecutionUnavailable />
    }
    return (
      <AuthShell>
        <AuthStatusContent title="Couldn't load execution">
          <AuthButton
            variant='primary'
            loading={refreshingExecution}
            loadingLabel='Trying again…'
            onClick={() => void refetchExecutionDetail()}
          >
            Try again
          </AuthButton>
        </AuthStatusContent>
      </AuthShell>
    )
  }

  if (!executionDetail) {
    return <ResumeExecutionUnavailable />
  }

  const selectPausePoint = (contextId: string) => {
    setSelectedContextIdOverride(contextId)
    setError(null)
    setMessage(null)
  }
  const latestResumeEntry = selectedDetail?.pausePoint.latestResumeEntry
  const submittedInput = latestResumeEntry?.resumeInput
  const detailLoadNotice = detailLoadError && (
    <ResourceLoadError
      message="Couldn't load details"
      onRetry={() => void refetchDetail()}
      isRetrying={fetchingDetail}
    />
  )

  return (
    <ResumeFrame>
      <div className='mx-auto w-full max-w-page px-page-inline py-page-block'>
        {executionLoadError != null && (
          <div className='mb-6'>
            <ResourceLoadError
              message="Couldn't load execution"
              onRetry={() => void refetchExecutionDetail()}
              isRetrying={refreshingExecution}
            />
          </div>
        )}
        <div className='mb-8 flex items-center justify-between gap-4'>
          <h1 className={pageHeadingClassName}>Paused execution</h1>
          <Chip
            onClick={handleRefreshExecution}
            disabled={refreshingExecution}
            leftAdornment={
              refreshingExecution ? <Spinner /> : <RefreshCw className={chipContentIconClass} />
            }
          >
            Refresh
          </Chip>
        </div>

        <div
          className={cn(
            'grid grid-cols-1 gap-6',
            pausePoints.length > 1 && 'md:grid-cols-[280px_minmax(0,1fr)]'
          )}
        >
          {pausePoints.length > 1 && (
            <Section label='Pause points' empty={null}>
              {pausePoints.map((pause) => {
                const selected = pause.contextId === selectedContextId
                return (
                  <ActivityRow
                    density='regular'
                    key={pause.contextId}
                    title={getBlockName(pause)}
                    textMetadata={<StatusBadge status={pause.resumeStatus} />}
                    render={
                      <button
                        type='button'
                        aria-current={selected || undefined}
                        onClick={() => selectPausePoint(pause.contextId)}
                        className={cn(selected && 'tint-active')}
                      />
                    }
                  />
                )
              })}
            </Section>
          )}

          <div {...SETTINGS_FRAME_ATTRIBUTE} className='flex min-w-0 flex-col gap-6'>
            {pausePoints.length === 0 ? (
              <EmptyLine>No pause points</EmptyLine>
            ) : loadingDetail && !selectedDetail ? (
              <div className='flex h-50'>
                <LoadingStatus>Loading details…</LoadingStatus>
              </div>
            ) : !selectedContextId ? (
              <p className='text-sm text-[var(--text-muted)]'>Select a pause point</p>
            ) : !selectedDetail ? (
              detailLoadNotice
            ) : (
              <>
                {detailLoadNotice}
                <SettingsSection
                  label={getBlockName(selectedDetail.pausePoint)}
                  action={
                    <span className='flex items-center gap-2'>
                      <StatusBadge status={selectedStatus} />
                      {queuePosition && queuePosition > 0 && <Badge>Queue #{queuePosition}</Badge>}
                    </span>
                  }
                >
                  <p className='text-sm text-[var(--text-muted)]'>
                    Paused at {formatDate(selectedDetail.pausePoint.registeredAt)}
                  </p>
                  {selectedDetail.pausePoint.automaticResumeWaitingReason && (
                    <div className='flex flex-col gap-1'>
                      <Label>Waiting to resume automatically</Label>
                      <p className='text-sm text-[var(--text-muted)]'>
                        {selectedDetail.pausePoint.automaticResumeWaitingReason}
                      </p>
                    </div>
                  )}
                </SettingsSection>

                {selectedStatus === 'resumed' || selectedStatus === 'failed' ? (
                  <SettingsSection label='Resume form'>
                    {selectedStatus === 'failed' && latestResumeEntry?.failureReason && (
                      <p role='alert' className='text-sm text-[var(--text-error)]'>
                        {latestResumeEntry.failureReason}
                      </p>
                    )}
                    {inputFormatFields.length > 0 && submittedInput ? (
                      inputFormatFields.map((field) => (
                        <div key={field.id} className='flex flex-col gap-2'>
                          <Label>{field.label}</Label>
                          {field.description && (
                            <p className='text-caption text-[var(--text-muted)]'>
                              {field.description}
                            </p>
                          )}
                          {renderDisabledFieldInput(
                            field,
                            submittedInput?.submission ?? submittedInput ?? {}
                          )}
                        </div>
                      ))
                    ) : submittedInput ? (
                      <ChipTextarea
                        value={JSON.stringify(submittedInput, null, 2)}
                        viewOnly
                        rows={6}
                      />
                    ) : (
                      <EmptyLine>No input provided</EmptyLine>
                    )}
                  </SettingsSection>
                ) : (
                  <>
                    <SettingsSection label='Display data'>
                      {responseStructureRows.length > 0 ? (
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>Field</TableHead>
                              <TableHead>Type</TableHead>
                              <TableHead>Value</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {responseStructureRows.map((row) => (
                              <TableRow key={row.id}>
                                <TableCell>{row.name}</TableCell>
                                <TableCell>{row.type}</TableCell>
                                <TableCell>{renderStructuredValuePreview(row.value)}</TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      ) : (
                        <EmptyLine>No data to display</EmptyLine>
                      )}
                    </SettingsSection>

                    {isHumanMode && hasInputFormat ? (
                      <SettingsSection label='Resume form'>
                        {inputFormatFields.map((field) => (
                          <div key={field.id} className='flex flex-col gap-2'>
                            <Label>
                              {field.label}
                              {field.required && (
                                <span className='ml-1 text-[var(--text-error)]'>*</span>
                              )}
                            </Label>
                            {field.description && (
                              <p className='text-caption text-[var(--text-muted)]'>
                                {field.description}
                              </p>
                            )}
                            {renderFieldInput(field)}
                            {formErrors[field.name] && (
                              <p role='alert' className='text-caption text-[var(--text-error)]'>
                                {formErrors[field.name]}
                              </p>
                            )}
                          </div>
                        ))}
                      </SettingsSection>
                    ) : (
                      <SettingsSection label='Resume input (JSON)'>
                        <ChipTextarea
                          value={resumeInput}
                          onChange={(e) => {
                            setResumeInput(e.target.value)
                            if (selectedContextId) {
                              resumeInputsRef.current = {
                                ...resumeInputsRef.current,
                                [selectedContextId]: e.target.value,
                              }
                            }
                          }}
                          placeholder='{"example": "value"}'
                          rows={6}
                          spellCheck={false}
                          className='min-h-45 font-mono'
                        />
                      </SettingsSection>
                    )}

                    {error && (
                      <p role='alert' className='text-sm text-[var(--text-error)]'>
                        {error}
                      </p>
                    )}
                    {message && (
                      <p role='status' className='text-sm text-[var(--text-muted)]'>
                        {message}
                      </p>
                    )}

                    <Chip
                      variant='primary'
                      className='self-end'
                      onClick={handleResume}
                      disabled={resumeDisabled}
                    >
                      {loadingAction ? 'Resuming…' : 'Resume execution'}
                    </Chip>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </ResumeFrame>
  )
}
