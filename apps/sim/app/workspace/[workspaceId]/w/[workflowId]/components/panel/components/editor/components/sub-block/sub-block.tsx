import { type JSX, memo, type MouseEvent, useCallback, useMemo, useRef, useState } from 'react'
import { Button, cn, Input, Label, Tooltip } from '@sim/emcn'
import {
  ArrowLeftRight,
  ArrowUp,
  Check,
  Clipboard,
  SquareArrowUpRight,
  TriangleAlert,
} from '@sim/emcn/icons'
import { isEqual } from 'es-toolkit'
import type { FilterRule, SortRule } from '@/lib/table/query-builder/constants'
import type { FallbackModelEntry } from '@/lib/workflows/blocks/fallback-models'
import { buildSubBlockValues } from '@/lib/workflows/subblocks/visibility'
import { useWorkflowScope } from '@/app/workspace/[workspaceId]/providers/workflow-scope-provider'
import {
  CheckboxList,
  Code,
  ComboBox,
  ConditionInput,
  CredentialSelector,
  DocumentTagEntry,
  Dropdown,
  EvalInput,
  FileUpload,
  FilterBuilder,
  GroupedCheckboxList,
  InputFormat,
  InputMapping,
  KnowledgeBaseSelector,
  KnowledgeTagFilters,
  LongInput,
  McpDynamicArgs,
  McpServerSelector,
  McpToolSelector,
  MessagesInput,
  ModelFallbackList,
  ResponseFormat,
  ScheduleInfo,
  SelectorInput,
  type SelectorOverrides,
  ShortInput,
  SkillInput,
  SliderInput,
  SortBuilder,
  Switch,
  Table,
  TableSelector,
  Text,
  TimeInput,
  ToolInput,
  VariablesInput,
  WorkflowInputMapper,
  WorkflowOutputSelector,
  WorkflowSelectorInput,
  WorkspaceFolderSelector,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components'
import { MODAL_REGISTRY } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/modal-registry'
import { useDependsOnGate } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/hooks/use-depends-on-gate'
import type { SubBlockConfig } from '@/blocks/types'
import { useWebhookManagement } from '@/hooks/use-webhook-management'

const SLACK_OVERRIDES: SelectorOverrides = {
  transformContext: (context, deps) => {
    // v1 gates on authMethod (raw bot token vs OAuth); v2 has one merged
    // credential field for actions and customBotCredential for triggers.
    const authMethod = deps.authMethod as string
    const oauthCredential =
      authMethod === 'bot_token'
        ? String(deps.botToken ?? '')
        : String(deps.credential ?? deps.customBotCredential ?? '')
    return { ...context, oauthCredential }
  },
}

const FOLDER_OVERRIDES: SelectorOverrides = {
  getDefaultValue: (subBlock) => {
    const isGmail = subBlock.serviceId === 'gmail'
    const isCopyDest = subBlock.canonicalParamId === 'copyDestinationId'
    return isGmail && !isCopyDest ? 'INBOX' : null
  },
}

/**
 * Interface for wand control handlers exposed by sub-block inputs
 */
export interface WandControlHandlers {
  onWandTrigger: (prompt: string) => void
  isWandActive: boolean
  isWandStreaming: boolean
}

/**
 * Props for the SubBlock component.
 *
 * @remarks
 * SubBlock renders a single configurable input within a workflow block,
 * supporting various input types, preview mode, and conditional requirements.
 */
interface SubBlockProps {
  blockId: string
  config: SubBlockConfig
  isPreview?: boolean
  subBlockValues?: Record<string, any>
  disabled?: boolean
  allowExpandInPreview?: boolean
  canonicalToggle?: {
    mode: 'basic' | 'advanced'
    disabled?: boolean
    onToggle?: () => void
  }
  labelSuffix?: React.ReactNode
  /** Provides sibling values for dependency resolution in non-preview contexts (e.g. tool-input) */
  dependencyContext?: Record<string, unknown>
}

/**
 * Returns whether the field is required for validation.
 *
 * @remarks
 * Evaluates conditional requirements based on current field values.
 * Supports boolean, condition objects, and functions that return conditions.
 *
 * @param config - The sub-block configuration containing requirement rules
 * @param values - Flat sibling values for condition evaluation
 * @returns `true` if the field is required based on current context
 */
const isFieldRequired = (config: SubBlockConfig, values?: Record<string, any>): boolean => {
  if (!config.required) return false
  if (typeof config.required === 'boolean') return config.required

  const evalCond = (
    cond: {
      field: string
      value: string | number | boolean | Array<string | number | boolean>
      not?: boolean
      and?: {
        field: string
        value: string | number | boolean | Array<string | number | boolean> | undefined
        not?: boolean
      }
    },
    values: Record<string, any>
  ): boolean => {
    const fieldValue = values[cond.field]
    const condValue = cond.value

    let match: boolean
    if (Array.isArray(condValue)) {
      match = condValue.includes(fieldValue)
    } else {
      match = fieldValue === condValue
    }

    if (cond.not) match = !match

    if (cond.and) {
      const andFieldValue = values[cond.and.field]
      const andCondValue = cond.and.value
      let andMatch: boolean
      if (Array.isArray(andCondValue)) {
        andMatch = andCondValue.includes(andFieldValue)
      } else {
        andMatch = andFieldValue === andCondValue
      }
      if (cond.and.not) andMatch = !andMatch
      match = match && andMatch
    }

    return match
  }

  const condition =
    typeof config.required === 'function' ? config.required(values) : config.required
  return evalCond(condition, values || {})
}

/** The flat sibling values a field's `required` and `missingWhen` are evaluated against. */
const getRequiredValues = ({
  isPreview,
  subBlockValues,
  dependencyContext,
}: Pick<SubBlockProps, 'isPreview' | 'subBlockValues' | 'dependencyContext'>):
  Record<string, unknown> | undefined => {
  if (!isPreview && dependencyContext) return dependencyContext
  return subBlockValues ? buildSubBlockValues(subBlockValues) : undefined
}

/**
 * Retrieves the preview value for a specific sub-block.
 *
 * @remarks
 * Only returns a value when in preview mode and subBlockValues are provided.
 * Returns `null` if the value is not found in the subblock values.
 *
 * @param config - The sub-block configuration
 * @param isPreview - Whether the component is in preview mode
 * @param subBlockValues - Optional record of sub-block values
 * @returns The preview value, `null` if not found, or `undefined` if not in preview
 */
const getPreviewValue = (
  config: SubBlockConfig,
  isPreview: boolean,
  subBlockValues?: Record<string, any>
): unknown => {
  if (!isPreview || !subBlockValues) return undefined
  return subBlockValues[config.id]?.value ?? null
}

/** The text a text-valued field's `value()` thunk seeds; a switch or slider seeds no text. */
const textDefault = (
  config: SubBlockConfig,
  values: Record<string, unknown> = {}
): string | undefined => {
  const seeded = typeof config.value === 'function' ? config.value(values) : undefined
  return typeof seeded === 'string' ? seeded : undefined
}

/**
 * Renders the label with optional validation and description tooltips.
 *
 * @param config - The sub-block configuration defining the label content
 * @param isValidJson - Whether the JSON content is valid (for code blocks)
 * @param requiredValues - Flat sibling values for evaluating conditional requirements
 * @param wandState - State and handlers for the inline AI generate feature
 * @param canonicalToggle - Metadata and handlers for the basic/advanced mode toggle
 * @param canonicalToggleIsDisabled - Whether the canonical toggle is disabled (includes dependsOn gating)
 * @param copyState - State and handler for the copy-to-clipboard button
 * @param labelSuffix - Additional content rendered after the label text
 * @returns The label JSX element, or `null` for switch types or when no title is defined
 */
const renderLabel = (
  config: SubBlockConfig,
  isValidJson: boolean,
  requiredValues?: Record<string, any>,
  wandState?: {
    isSearchActive: boolean
    searchQuery: string
    isWandEnabled: boolean
    isPreview: boolean
    isStreaming: boolean
    disabled: boolean
    onSearchClick: () => void
    onSearchBlur: () => void
    onSearchChange: (value: string) => void
    onSearchSubmit: () => void
    onSearchCancel: () => void
    searchInputRef: React.RefObject<HTMLInputElement | null>
  },
  canonicalToggle?: {
    mode: 'basic' | 'advanced'
    disabled?: boolean
    onToggle?: () => void
  },
  canonicalToggleIsDisabled?: boolean,
  copyState?: {
    showCopyButton: boolean
    copied: boolean
    onCopy: () => void
  },
  labelSuffix?: React.ReactNode,
  externalLink?: {
    show: boolean
    onClick: () => void
    tooltip: string
  }
): JSX.Element | null => {
  if (config.type === 'switch') return null
  if (!config.title) return null

  const required =
    isFieldRequired(config, requiredValues) || config.missingWhen?.(requiredValues ?? {}) === true
  const showWand = wandState?.isWandEnabled && !wandState.isPreview && !wandState.disabled
  const showCanonicalToggle = !!canonicalToggle && !wandState?.isPreview
  const showCopy = copyState?.showCopyButton && !wandState?.isPreview
  const showExternalLink = externalLink?.show && !wandState?.isPreview
  const canonicalToggleDisabledResolved = canonicalToggleIsDisabled ?? canonicalToggle?.disabled

  return (
    <div className='flex items-center justify-between gap-1.5 pl-0.5'>
      <Label className='flex items-baseline gap-1.5 whitespace-nowrap'>
        {config.title}
        {required && <span className='ml-0.5'>*</span>}
        {labelSuffix}
        {config.type === 'code' &&
          config.language === 'json' &&
          !isValidJson &&
          !wandState?.isStreaming && (
            <Tooltip.Root>
              <Tooltip.Trigger asChild>
                <span className='inline-flex'>
                  <TriangleAlert className='size-3 shrink-0 cursor-pointer text-[var(--text-error)]' />
                </span>
              </Tooltip.Trigger>
              <Tooltip.Content side='top'>
                <p>Invalid JSON</p>
              </Tooltip.Content>
            </Tooltip.Root>
          )}
      </Label>
      <div className='flex min-w-0 flex-1 items-center justify-end gap-1.5'>
        {showCopy && (
          <Tooltip.Root>
            <Tooltip.Trigger asChild>
              <button
                type='button'
                onClick={copyState.onCopy}
                className='-my-1 flex size-5 items-center justify-center'
                aria-label='Copy value'
              >
                {copyState.copied ? (
                  <Check className='size-3 text-[var(--text-success)]' />
                ) : (
                  <Clipboard className='size-3 text-[var(--text-icon)]' />
                )}
              </button>
            </Tooltip.Trigger>
            <Tooltip.Content side='top'>
              <p>{copyState.copied ? 'Copied!' : 'Copy'}</p>
            </Tooltip.Content>
          </Tooltip.Root>
        )}
        {showWand && (
          <>
            {!wandState.isSearchActive ? (
              <Button
                variant='active'
                className='-my-1 h-5 py-0 text-xs'
                onClick={wandState.onSearchClick}
              >
                Generate
              </Button>
            ) : (
              <div className='-my-1 flex max-w-[280px] min-w-[120px] flex-1 items-center gap-1'>
                <Input
                  ref={wandState.searchInputRef}
                  value={wandState.isStreaming ? 'Generating...' : wandState.searchQuery}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                    wandState.onSearchChange(e.target.value)
                  }
                  onBlur={(e: React.FocusEvent<HTMLInputElement>) => {
                    // Only close if clicking outside the input container (not on the submit button)
                    const relatedTarget = e.relatedTarget as HTMLElement | null
                    if (relatedTarget?.closest('button')) return
                    wandState.onSearchBlur()
                  }}
                  onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => {
                    if (
                      e.key === 'Enter' &&
                      wandState.searchQuery.trim() &&
                      !wandState.isStreaming
                    ) {
                      wandState.onSearchSubmit()
                    } else if (e.key === 'Escape') {
                      wandState.onSearchCancel()
                    }
                  }}
                  disabled={wandState.isStreaming}
                  className={cn(
                    'h-5 min-w-[80px] flex-1 text-xs',
                    wandState.isStreaming && 'text-[var(--text-muted)]'
                  )}
                  placeholder='Generate with AI...'
                />
                <Button
                  aria-label='Generate'
                  variant='primary'
                  disabled={!wandState.searchQuery.trim() || wandState.isStreaming}
                  onMouseDown={(e: React.MouseEvent) => {
                    e.preventDefault()
                    e.stopPropagation()
                  }}
                  onClick={(e: React.MouseEvent) => {
                    e.stopPropagation()
                    wandState.onSearchSubmit()
                  }}
                  className='size-[20px] shrink-0 p-0'
                >
                  <ArrowUp className='size-[12px]' />
                </Button>
              </div>
            )}
          </>
        )}
        {showExternalLink && (
          <Tooltip.Root>
            <Tooltip.Trigger asChild>
              <button
                type='button'
                className='flex size-[12px] shrink-0 items-center justify-center bg-transparent p-0'
                onClick={externalLink?.onClick}
                aria-label={externalLink?.tooltip}
              >
                <SquareArrowUpRight className='h-[12px]! w-[12px]! text-[var(--text-secondary)]' />
              </button>
            </Tooltip.Trigger>
            <Tooltip.Content side='top'>
              <p>{externalLink?.tooltip}</p>
            </Tooltip.Content>
          </Tooltip.Root>
        )}
        {showCanonicalToggle && (
          <Tooltip.Root>
            <Tooltip.Trigger asChild>
              <button
                type='button'
                className='flex size-[12px] shrink-0 items-center justify-center bg-transparent p-0 disabled:cursor-not-allowed disabled:opacity-50'
                onClick={canonicalToggle?.onToggle}
                disabled={canonicalToggleDisabledResolved}
                aria-label={
                  canonicalToggle?.mode === 'advanced'
                    ? 'Switch to selector'
                    : 'Switch to manual ID'
                }
              >
                <ArrowLeftRight
                  className={cn(
                    'h-[12px]! w-[12px]!',
                    canonicalToggle?.mode === 'advanced'
                      ? 'text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)]'
                  )}
                />
              </button>
            </Tooltip.Trigger>
            <Tooltip.Content side='top'>
              <p>
                {canonicalToggle?.mode === 'advanced'
                  ? 'Switch to selector'
                  : 'Switch to manual ID'}
              </p>
            </Tooltip.Content>
          </Tooltip.Root>
        )}
      </div>
    </div>
  )
}

/**
 * Compares props for memo equality check.
 *
 * @param prevProps - Previous component props
 * @param nextProps - Next component props
 * @returns `true` if props are equal and re-render should be skipped
 */
const arePropsEqual = (prevProps: SubBlockProps, nextProps: SubBlockProps): boolean => {
  const subBlockId = prevProps.config.id
  const prevValue = prevProps.subBlockValues?.[subBlockId]?.value
  const nextValue = nextProps.subBlockValues?.[subBlockId]?.value

  const valueEqual = prevValue === nextValue || isEqual(prevValue, nextValue)

  const configEqual =
    prevProps.config.id === nextProps.config.id && prevProps.config.type === nextProps.config.type

  const canonicalToggleEqual =
    !!prevProps.canonicalToggle === !!nextProps.canonicalToggle &&
    prevProps.canonicalToggle?.mode === nextProps.canonicalToggle?.mode &&
    prevProps.canonicalToggle?.disabled === nextProps.canonicalToggle?.disabled

  /** A sibling's value can change whether the label marks this field as missing. */
  const { missingWhen } = nextProps.config
  const missingEqual =
    !missingWhen ||
    missingWhen(getRequiredValues(prevProps) ?? {}) ===
      missingWhen(getRequiredValues(nextProps) ?? {})

  return (
    prevProps.blockId === nextProps.blockId &&
    configEqual &&
    missingEqual &&
    prevProps.isPreview === nextProps.isPreview &&
    valueEqual &&
    prevProps.disabled === nextProps.disabled &&
    prevProps.allowExpandInPreview === nextProps.allowExpandInPreview &&
    canonicalToggleEqual &&
    prevProps.labelSuffix === nextProps.labelSuffix &&
    prevProps.dependencyContext === nextProps.dependencyContext
  )
}

/**
 * Renders a single workflow sub-block input based on config.type.
 *
 * @param blockId - The parent block identifier
 * @param config - Configuration defining the input type and properties
 * @param isPreview - Whether to render in preview mode
 * @param subBlockValues - Current values of all subblocks
 * @param disabled - Whether the input is disabled
 * @param allowExpandInPreview - Whether to allow expanding in preview mode
 * @param canonicalToggle - Metadata and handlers for the basic/advanced mode toggle
 * @param labelSuffix - Additional content rendered after the label text
 * @param dependencyContext - Sibling values for dependency resolution in non-preview contexts (e.g. tool-input)
 */
function SubBlockComponent({
  blockId,
  config,
  isPreview = false,
  subBlockValues,
  disabled = false,
  allowExpandInPreview,
  canonicalToggle,
  labelSuffix,
  dependencyContext,
}: SubBlockProps): JSX.Element {
  const { workspaceId } = useWorkflowScope()

  const [isValidJson, setIsValidJson] = useState(true)
  const [isSearchActive, setIsSearchActive] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [copied, setCopied] = useState(false)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const wandControlRef = useRef<WandControlHandlers | null>(null)

  const webhookManagement = useWebhookManagement({
    blockId,
    triggerId: undefined,
    isPreview,
    useWebhookUrl: config.useWebhookUrl,
    providerWebhookUrl: config.providerWebhookUrl,
  })

  const handleMouseDown = (e: MouseEvent<HTMLDivElement>): void => {
    e.stopPropagation()
  }

  const handleValidationChange = (isValid: boolean): void => {
    setIsValidJson(isValid)
  }

  const isWandEnabled = config.wandConfig?.enabled ?? false

  /**
   * Handles copying the webhook URL to clipboard.
   */
  const handleCopy = useCallback(() => {
    const textToCopy = webhookManagement?.webhookUrl
    if (textToCopy) {
      navigator.clipboard.writeText(textToCopy)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    }
  }, [webhookManagement?.webhookUrl])

  const tableId =
    config.type === 'table-selector' && subBlockValues
      ? (subBlockValues[config.id]?.value as string | null)
      : null
  const hasSelectedTable = tableId && !tableId.startsWith('<')

  const knowledgeBaseId =
    config.type === 'knowledge-base-selector' && subBlockValues
      ? (subBlockValues[config.id]?.value as string | null)
      : null
  const hasSelectedKnowledgeBase = knowledgeBaseId && !knowledgeBaseId.startsWith('<')

  const handleNavigateToTable = useCallback(() => {
    if (tableId && workspaceId) {
      window.open(`/workspace/${workspaceId}/tables/${tableId}`, '_blank')
    }
  }, [workspaceId, tableId])

  const handleNavigateToKnowledgeBase = useCallback(() => {
    if (knowledgeBaseId && workspaceId) {
      window.open(`/workspace/${workspaceId}/knowledge/${knowledgeBaseId}`, '_blank')
    }
  }, [workspaceId, knowledgeBaseId])

  const externalLink = useMemo(() => {
    if (config.type === 'table-selector' && hasSelectedTable) {
      return {
        show: true,
        onClick: handleNavigateToTable,
        tooltip: 'View table',
      }
    }
    if (config.type === 'knowledge-base-selector' && hasSelectedKnowledgeBase) {
      return {
        show: true,
        onClick: handleNavigateToKnowledgeBase,
        tooltip: 'View knowledge base',
      }
    }
    return undefined
  }, [
    config.type,
    hasSelectedTable,
    handleNavigateToTable,
    hasSelectedKnowledgeBase,
    handleNavigateToKnowledgeBase,
  ])

  /**
   * Handles wand icon click to activate inline prompt mode.
   * Focuses the input after a brief delay to ensure DOM is ready.
   */
  const handleSearchClick = (): void => {
    setIsSearchActive(true)
    setTimeout(() => {
      searchInputRef.current?.focus()
    }, 0)
  }

  /**
   * Handles search input blur event.
   * Deactivates the search mode if the query is empty and not currently streaming.
   */
  const handleSearchBlur = (): void => {
    if (!searchQuery.trim() && !wandControlRef.current?.isWandStreaming) {
      setIsSearchActive(false)
    }
  }

  /**
   * Handles search query change.
   *
   * @param value - The new search query value
   */
  const handleSearchChange = (value: string): void => {
    setSearchQuery(value)
  }

  /**
   * Handles search submit to trigger AI generation.
   * Clears the query and deactivates search mode after submission.
   */
  const handleSearchSubmit = (): void => {
    if (searchQuery.trim() && wandControlRef.current) {
      wandControlRef.current.onWandTrigger(searchQuery)
      setSearchQuery('')
      setIsSearchActive(false)
    }
  }

  /**
   * Handles search cancel to exit AI prompt mode.
   * Clears the query and deactivates search mode.
   */
  const handleSearchCancel = (): void => {
    setSearchQuery('')
    setIsSearchActive(false)
  }

  const previewValue = getPreviewValue(config, isPreview, subBlockValues) as
    string | string[] | null | undefined

  const requiredValues = getRequiredValues({ isPreview, subBlockValues, dependencyContext })
  const contextValues = dependencyContext ?? (isPreview ? subBlockValues : undefined)

  const { finalDisabled: gatedDisabled } = useDependsOnGate(blockId, config, {
    disabled,
    isPreview,
    previewContextValues: contextValues,
  })

  const isDisabled = gatedDisabled

  /**
   * Selects and renders the appropriate input component based on config.type.
   *
   * @remarks
   * Maps the config type to the corresponding input component with all
   * necessary props. Falls back to an error message for unknown types.
   *
   * @returns The appropriate input component JSX element
   */
  const renderInput = (): JSX.Element => {
    switch (config.type) {
      case 'short-input':
        return (
          <ShortInput
            blockId={blockId}
            subBlockId={config.id}
            placeholder={config.placeholder}
            password={config.password}
            readOnly={config.readOnly}
            useWebhookUrl={config.useWebhookUrl}
            config={config}
            isPreview={isPreview}
            previewValue={previewValue as string | null | undefined}
            disabled={isDisabled}
            wandControlRef={wandControlRef}
            hideInternalWand={true}
          />
        )

      case 'long-input':
        return (
          <LongInput
            blockId={blockId}
            subBlockId={config.id}
            placeholder={config.placeholder}
            password={config.password}
            rows={config.rows}
            config={config}
            isPreview={isPreview}
            previewValue={previewValue as any}
            disabled={isDisabled}
            wandControlRef={wandControlRef}
            hideInternalWand={true}
          />
        )

      case 'dropdown':
        return (
          <div role='presentation' onMouseDown={handleMouseDown}>
            <Dropdown
              blockId={blockId}
              subBlockId={config.id}
              options={config.options as { label: string; id: string }[]}
              defaultValue={textDefault(config)}
              placeholder={config.placeholder}
              isPreview={isPreview}
              previewValue={previewValue}
              disabled={isDisabled}
              multiSelect={config.multiSelect}
              selectorKey={config.selectorKey}
              selectorExcludeSelf={config.selectorExcludeSelf}
              dependsOn={config.dependsOn}
              searchable={config.searchable}
              preserveLabelCase={config.preserveLabelCase}
            />
          </div>
        )

      case 'table-selector':
        return (
          <div role='presentation' onMouseDown={handleMouseDown}>
            <TableSelector
              blockId={blockId}
              subBlock={config}
              disabled={isDisabled}
              isPreview={isPreview}
              previewValue={previewValue as string | null}
            />
          </div>
        )

      case 'combobox':
        return (
          <div role='presentation' onMouseDown={handleMouseDown}>
            <ComboBox
              blockId={blockId}
              subBlockId={config.id}
              options={config.options as { label: string; id: string }[]}
              defaultValue={textDefault(config)}
              placeholder={config.placeholder}
              isPreview={isPreview}
              previewValue={previewValue as any}
              disabled={isDisabled}
              config={config}
              selectorKey={config.selectorKey}
              selectorExcludeSelf={config.selectorExcludeSelf}
              dependsOn={config.dependsOn}
            />
          </div>
        )

      case 'slider':
        return (
          <SliderInput
            blockId={blockId}
            subBlockId={config.id}
            min={config.min}
            max={config.max}
            defaultValue={(config.min || 0) + ((config.max || 100) - (config.min || 0)) / 2}
            step={config.step}
            integer={config.integer}
            isPreview={isPreview}
            previewValue={previewValue as any}
            disabled={isDisabled}
          />
        )

      case 'table':
        return (
          <Table
            blockId={blockId}
            subBlockId={config.id}
            columns={config.columns ?? []}
            password={config.password}
            isPreview={isPreview}
            previewValue={previewValue as any}
            disabled={isDisabled}
          />
        )

      case 'code':
        return (
          <Code
            blockId={blockId}
            subBlockId={config.id}
            placeholder={config.placeholder}
            password={config.password}
            language={config.language}
            generationType={config.generationType}
            value={textDefault(config, subBlockValues)}
            isPreview={isPreview}
            previewValue={previewValue as string | null | undefined}
            disabled={isDisabled}
            readOnly={config.readOnly}
            collapsible={config.collapsible}
            defaultCollapsed={config.defaultCollapsed}
            defaultValue={config.defaultValue}
            showCopyButton={config.showCopyButton}
            onValidationChange={handleValidationChange}
            wandConfig={
              config.wandConfig || {
                enabled: false,
                prompt: '',
                placeholder: '',
              }
            }
            wandControlRef={wandControlRef}
            hideInternalWand={true}
          />
        )

      case 'switch':
        return (
          <Switch
            blockId={blockId}
            subBlockId={config.id}
            title={config.title ?? ''}
            value={typeof config.defaultValue === 'boolean' ? config.defaultValue : undefined}
            isPreview={isPreview}
            previewValue={previewValue as any}
            disabled={isDisabled}
          />
        )

      case 'tool-input':
        return (
          <ToolInput
            blockId={blockId}
            subBlockId={config.id}
            isPreview={isPreview}
            previewValue={previewValue}
            disabled={allowExpandInPreview ? false : isDisabled}
            allowExpandInPreview={allowExpandInPreview}
          />
        )

      case 'skill-input':
        return (
          <SkillInput
            blockId={blockId}
            subBlockId={config.id}
            isPreview={isPreview}
            previewValue={previewValue}
            disabled={isDisabled}
          />
        )

      case 'checkbox-list':
        return (
          <CheckboxList
            blockId={blockId}
            options={
              config.options as {
                label: string
                id: string
                defaultChecked?: boolean
                description?: string
              }[]
            }
            isPreview={isPreview}
            subBlockValues={subBlockValues}
            disabled={isDisabled}
            subBlockId={config.id}
          />
        )

      case 'grouped-checkbox-list':
        return (
          <GroupedCheckboxList
            blockId={blockId}
            subBlockId={config.id}
            options={config.options as { label: string; id: string; group?: string }[]}
            isPreview={isPreview}
            subBlockValues={subBlockValues ?? {}}
            disabled={isDisabled}
          />
        )

      case 'condition-input':
        return (
          <ConditionInput
            blockId={blockId}
            subBlockId={config.id}
            isPreview={isPreview}
            previewValue={previewValue as any}
            disabled={isDisabled}
          />
        )

      case 'router-input':
        return (
          <ConditionInput
            blockId={blockId}
            subBlockId={config.id}
            isPreview={isPreview}
            previewValue={previewValue as any}
            disabled={isDisabled}
            mode='router'
          />
        )

      case 'eval-input':
        return (
          <EvalInput
            blockId={blockId}
            subBlockId={config.id}
            isPreview={isPreview}
            previewValue={previewValue as any}
            disabled={isDisabled}
          />
        )

      case 'time-input':
        return (
          <TimeInput
            blockId={blockId}
            subBlockId={config.id}
            placeholder={config.placeholder}
            isPreview={isPreview}
            previewValue={previewValue as any}
            disabled={isDisabled}
          />
        )

      case 'file-upload':
        return (
          <FileUpload
            blockId={blockId}
            subBlockId={config.id}
            acceptedTypes={config.acceptedTypes || '*'}
            multiple={config.multiple === true}
            maxSize={config.maxSize}
            maxTotalSize={config.maxTotalSize}
            requiresCloudStorage={config.requiresCloudStorage === true}
            checksModelInputs={config.checksModelInputs === true}
            folderScope={config.folderScope}
            isPreview={isPreview}
            previewValue={previewValue as any}
            previewModel={isPreview ? subBlockValues?.model?.value : undefined}
            disabled={isDisabled}
          />
        )

      case 'schedule-info':
        return <ScheduleInfo blockId={blockId} isPreview={isPreview} />

      case 'oauth-input':
        return (
          <CredentialSelector
            blockId={blockId}
            subBlock={config}
            disabled={isDisabled}
            isPreview={isPreview}
            previewValue={previewValue}
            previewContextValues={contextValues}
          />
        )

      case 'file-selector':
      case 'sheet-selector':
      case 'project-selector':
      case 'column-selector':
        return (
          <SelectorInput
            blockId={blockId}
            subBlock={config}
            disabled={isDisabled}
            isPreview={isPreview}
            previewValue={previewValue}
            previewContextValues={contextValues}
          />
        )

      case 'folder-selector':
        if (config.resourceType) {
          return (
            <WorkspaceFolderSelector
              blockId={blockId}
              subBlock={config}
              disabled={isDisabled}
              required={isFieldRequired(config, requiredValues)}
              isPreview={isPreview}
              previewValue={previewValue}
            />
          )
        }
        return (
          <SelectorInput
            blockId={blockId}
            subBlock={config}
            disabled={isDisabled}
            isPreview={isPreview}
            previewValue={previewValue}
            previewContextValues={contextValues}
            overrides={FOLDER_OVERRIDES}
          />
        )

      case 'knowledge-base-selector':
        return (
          <KnowledgeBaseSelector
            blockId={blockId}
            subBlock={config}
            disabled={isDisabled}
            isPreview={isPreview}
            previewValue={previewValue as any}
          />
        )

      case 'knowledge-tag-filters':
        return (
          <KnowledgeTagFilters
            blockId={blockId}
            subBlock={config}
            disabled={isDisabled}
            isPreview={isPreview}
            previewValue={previewValue as any}
            previewContextValues={contextValues}
          />
        )

      case 'document-tag-entry':
        return (
          <DocumentTagEntry
            blockId={blockId}
            subBlock={config}
            disabled={isDisabled}
            isPreview={isPreview}
            previewValue={previewValue as any}
            previewContextValues={contextValues}
          />
        )

      case 'document-selector':
        return (
          <SelectorInput
            blockId={blockId}
            subBlock={config}
            disabled={isDisabled}
            isPreview={isPreview}
            previewValue={previewValue}
            previewContextValues={contextValues}
          />
        )

      case 'input-format':
        return (
          <InputFormat
            blockId={blockId}
            subBlockId={config.id}
            isPreview={isPreview}
            previewValue={previewValue as any}
            disabled={isDisabled}
            config={config}
            showValue={true}
          />
        )

      case 'input-mapping':
        return (
          <InputMapping
            blockId={blockId}
            subBlock={config}
            isPreview={isPreview}
            previewValue={previewValue as any}
            disabled={isDisabled}
            previewContextValues={contextValues}
          />
        )

      case 'workflow-input-mapper':
        return (
          <WorkflowInputMapper
            blockId={blockId}
            subBlock={config}
            isPreview={isPreview}
            previewValue={previewValue as string | null | undefined}
            disabled={isDisabled}
            contextValues={contextValues}
          />
        )

      case 'variables-input':
        return (
          <VariablesInput
            blockId={blockId}
            subBlockId={config.id}
            isPreview={isPreview}
            previewValue={previewValue as any}
            disabled={isDisabled}
          />
        )

      case 'response-format':
        return (
          <ResponseFormat
            blockId={blockId}
            subBlockId={config.id}
            isPreview={isPreview}
            previewValue={previewValue}
            config={config}
            disabled={isDisabled}
          />
        )

      case 'filter-builder':
        return (
          <FilterBuilder
            blockId={blockId}
            subBlockId={config.id}
            isPreview={isPreview}
            previewValue={previewValue as FilterRule[] | null | undefined}
            disabled={isDisabled}
          />
        )

      case 'sort-builder':
        return (
          <SortBuilder
            blockId={blockId}
            subBlockId={config.id}
            isPreview={isPreview}
            previewValue={previewValue as SortRule[] | null | undefined}
            disabled={isDisabled}
          />
        )

      case 'channel-selector':
      case 'user-selector':
        return (
          <SelectorInput
            blockId={blockId}
            subBlock={config}
            disabled={isDisabled}
            isPreview={isPreview}
            previewValue={previewValue}
            previewContextValues={contextValues}
            overrides={SLACK_OVERRIDES}
          />
        )

      case 'workflow-selector':
        return (
          <WorkflowSelectorInput
            blockId={blockId}
            subBlock={config}
            disabled={isDisabled}
            isPreview={isPreview}
            previewValue={previewValue as string | null}
          />
        )

      case 'workflow-output-selector':
        return (
          <WorkflowOutputSelector
            blockId={blockId}
            subBlockId={config.id}
            isPreview={isPreview}
            previewValue={previewValue as string[] | null | undefined}
            disabled={isDisabled}
            placeholder={config.placeholder}
            outputFilter={config.outputFilter}
          />
        )

      case 'mcp-server-selector':
        return (
          <McpServerSelector
            blockId={blockId}
            subBlock={config}
            disabled={isDisabled}
            isPreview={isPreview}
            previewValue={previewValue as any}
          />
        )

      case 'mcp-tool-selector':
        return (
          <McpToolSelector
            blockId={blockId}
            subBlock={config}
            disabled={isDisabled}
            isPreview={isPreview}
            previewValue={previewValue as any}
            previewContextValues={contextValues}
          />
        )

      case 'mcp-dynamic-args':
        return (
          <McpDynamicArgs
            blockId={blockId}
            subBlockId={config.id}
            disabled={isDisabled}
            isPreview={isPreview}
            previewValue={previewValue}
            previewContextValues={contextValues}
          />
        )

      case 'text':
        return (
          <Text
            blockId={blockId}
            subBlockId={config.id}
            content={
              typeof config.value === 'function'
                ? (textDefault(config, subBlockValues) ?? '')
                : (config.defaultValue as string) || ''
            }
          />
        )
      case 'modal': {
        const ModalComponent = config.modalId ? MODAL_REGISTRY[config.modalId] : undefined
        if (!ModalComponent) {
          return (
            <div className='text-sm text-[var(--text-error)]'>
              Unknown modal: {String(config.modalId)}
            </div>
          )
        }
        return <ModalComponent blockId={blockId} isPreview={isPreview} disabled={isDisabled} />
      }
      case 'model-fallback-list':
        return (
          <ModelFallbackList
            blockId={blockId}
            subBlockId={config.id}
            isPreview={isPreview}
            previewValue={previewValue as FallbackModelEntry[] | null | undefined}
            previewPrimary={
              isPreview
                ? {
                    model: subBlockValues?.model?.value,
                    reasoningEffort: subBlockValues?.reasoningEffort?.value,
                    thinkingLevel: subBlockValues?.thinkingLevel?.value,
                    verbosity: subBlockValues?.verbosity?.value,
                  }
                : undefined
            }
            disabled={isDisabled}
          />
        )

      case 'messages-input':
        return (
          <MessagesInput
            blockId={blockId}
            subBlockId={config.id}
            config={config}
            isPreview={isPreview}
            previewValue={previewValue as any}
            disabled={isDisabled}
            wandControlRef={wandControlRef}
          />
        )

      default:
        return <div>Unknown input type: {config.type}</div>
    }
  }

  return (
    <div
      role='presentation'
      onMouseDown={handleMouseDown}
      data-workflow-search-subblock-id={config.id}
      data-workflow-search-canonical-id={config.canonicalParamId ?? config.id}
      className='subblock-content flex flex-col gap-2.5'
    >
      {renderLabel(
        config,
        isValidJson,
        requiredValues,
        {
          isSearchActive,
          searchQuery,
          isWandEnabled,
          isPreview,
          isStreaming: wandControlRef.current?.isWandStreaming ?? false,
          disabled: isDisabled,
          onSearchClick: handleSearchClick,
          onSearchBlur: handleSearchBlur,
          onSearchChange: handleSearchChange,
          onSearchSubmit: handleSearchSubmit,
          onSearchCancel: handleSearchCancel,
          searchInputRef,
        },
        canonicalToggle,
        Boolean(canonicalToggle?.disabled || disabled || isPreview),
        {
          showCopyButton: Boolean(
            config.showCopyButton && (config.useWebhookUrl || config.providerWebhookUrl)
          ),
          copied,
          onCopy: handleCopy,
        },
        labelSuffix,
        externalLink
      )}
      {renderInput()}
    </div>
  )
}

export const SubBlock = memo(SubBlockComponent, arePropsEqual)
