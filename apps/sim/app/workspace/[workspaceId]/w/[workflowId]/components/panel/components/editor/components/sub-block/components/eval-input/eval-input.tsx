import { useRef, useState } from 'react'
import { Button, cn, Input, Label, Textarea, Tooltip } from '@sim/emcn'
import { Plus, Trash } from '@sim/emcn/icons'
import { generateId } from '@sim/utils/id'
import { getMetricNameProblem, getMetricProblems } from '@/lib/workflows/evaluator-metrics'
import {
  createMetric,
  type EvalMetric,
  MetricTypeFields,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/eval-input/metric-type-fields'
import { formatDisplayText } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/formatted-text'
import { TagDropdown } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/tag-dropdown/tag-dropdown'
import { getActiveWorkflowSearchHighlight } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/workflow-search-highlight'
import { useSubBlockInput } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/hooks/use-sub-block-input'
import { useSubBlockValue } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/hooks/use-sub-block-value'
import { useActiveSearchTarget } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/providers/active-search-target-provider'
import { useAccessibleReferencePrefixes } from '@/app/workspace/[workspaceId]/w/[workflowId]/hooks/use-accessible-reference-prefixes'

interface EvalInputProps {
  blockId: string
  subBlockId: string
  isPreview?: boolean
  previewValue?: EvalMetric[] | null
  disabled?: boolean
}

export function EvalInput({
  blockId,
  subBlockId,
  isPreview = false,
  previewValue,
  disabled = false,
}: EvalInputProps) {
  const activeSearchTarget = useActiveSearchTarget()
  const [storeValue, setStoreValue] = useSubBlockValue<EvalMetric[]>(blockId, subBlockId)
  const accessiblePrefixes = useAccessibleReferencePrefixes(blockId)
  const descriptionInputRefs = useRef<Record<string, HTMLTextAreaElement>>({})
  const descriptionOverlayRefs = useRef<Record<string, HTMLDivElement>>({})

  // Use the extended hook for field-level management
  const inputController = useSubBlockInput({
    blockId,
    subBlockId,
    config: {
      id: subBlockId,
      type: 'eval-input',
      connectionDroppable: true,
    },
    isPreview,
    disabled,
  })

  const value = isPreview ? previewValue : storeValue

  const [defaultMetric] = useState(() => createMetric(generateId()))
  const metrics: EvalMetric[] = value || [defaultMetric]

  const getMetricSearchHighlight = (metricIndex: number, metricPath: Array<string | number>) =>
    getActiveWorkflowSearchHighlight({
      activeSearchTarget,
      blockId,
      subBlockId,
      valuePath: [metricIndex, ...metricPath],
    })

  const renderFieldLabel = (label: string) => <Label>{label}</Label>

  // Shown once the metric has a name, so a fresh card does not open in an error state.
  const metricProblems = (index: number): string[] => {
    const metric = metrics[index]
    if (!metric?.name?.trim()) return []
    if (metric.type !== undefined) return getMetricProblems(metrics, index)
    const nameProblem = getMetricNameProblem(metrics, index)
    return nameProblem ? [nameProblem] : []
  }

  const addMetric = () => {
    if (isPreview || disabled) return

    setStoreValue([...metrics, createMetric(generateId())])
  }

  const removeMetric = (id: string) => {
    if (isPreview || disabled || metrics.length === 1) return
    setStoreValue(metrics.filter((metric) => metric.id !== id))
  }

  const updateMetric = (id: string, field: 'name' | 'description', value: string) => {
    if (isPreview || disabled) return
    setStoreValue(
      metrics.map((metric) => (metric.id === id ? { ...metric, [field]: value } : metric))
    )
  }

  const replaceMetric = (next: EvalMetric) => {
    if (isPreview || disabled) return
    setStoreValue(metrics.map((metric) => (metric.id === next.id ? next : metric)))
  }

  const updateRange = (id: string, field: 'min' | 'max', value: string) => {
    if (isPreview || disabled) return
    setStoreValue(
      metrics.map((metric) =>
        metric.id === id
          ? {
              ...metric,
              range: {
                ...metric.range,
                [field]: value === '' ? undefined : Number.parseInt(value, 10),
              },
            }
          : metric
      )
    )
  }

  const handleRangeBlur = (id: string, field: 'min' | 'max', value: string) => {
    const sanitizedValue = value.replace(/[^\d.-]/g, '')
    const numValue = Number.parseFloat(sanitizedValue)

    setStoreValue(
      metrics.map((metric) =>
        metric.id === id
          ? {
              ...metric,
              range: {
                ...metric.range,
                [field]: !Number.isNaN(numValue) ? numValue : 0,
              },
            }
          : metric
      )
    )
  }

  const renderMetricHeader = (metric: EvalMetric, index: number) => (
    <div className='flex items-center justify-between overflow-hidden rounded-t-[4px] border-b border-[var(--border-1)] bg-[var(--surface-4)] px-2.5 py-[5px]'>
      <span className='text-sm text-[var(--text-tertiary)]'>Metric {index + 1}</span>
      <div className='flex items-center gap-2'>
        <Tooltip.Root key={`add-${metric.id}`}>
          <Tooltip.Trigger asChild>
            <Button
              variant='ghost'
              onClick={addMetric}
              disabled={isPreview || disabled}
              className='h-auto p-0'
            >
              <Plus className='size-[14px]' />
              <span className='sr-only'>Add metric</span>
            </Button>
          </Tooltip.Trigger>
          <Tooltip.Content>Add metric</Tooltip.Content>
        </Tooltip.Root>

        <Tooltip.Root key={`remove-${metric.id}`}>
          <Tooltip.Trigger asChild>
            <Button
              variant='ghost'
              onClick={() => removeMetric(metric.id)}
              disabled={isPreview || disabled || metrics.length === 1}
              className='h-auto p-0 text-[var(--text-error)] hover-hover:text-[var(--text-error)]'
            >
              <Trash className='size-[14px]' />
              <span className='sr-only'>Delete metric</span>
            </Button>
          </Tooltip.Trigger>
          <Tooltip.Content>Delete metric</Tooltip.Content>
        </Tooltip.Root>
      </div>
    </div>
  )

  return (
    <div className='space-y-2'>
      {metrics.map((metric, index) => (
        <div
          key={metric.id}
          data-metric-id={metric.id}
          className='group relative overflow-visible rounded-sm border border-[var(--border-1)]'
        >
          {renderMetricHeader(metric, index)}

          <div className='flex flex-col gap-2 border-[var(--border-1)] px-2.5 pt-1.5 pb-2.5'>
            <div key={`name-${metric.id}`} className='flex flex-col gap-1.5'>
              {renderFieldLabel('Name')}
              <div className='relative'>
                <Input
                  name='name'
                  value={metric.name}
                  onChange={(e) => updateMetric(metric.id, 'name', e.target.value)}
                  placeholder='Accuracy'
                  disabled={isPreview || disabled}
                  className='[letter-spacing:inherit] text-transparent caret-[var(--text-primary)] placeholder:text-[var(--text-muted)]'
                />
                <div
                  className={cn(
                    'pointer-events-none absolute inset-0 flex items-center overflow-hidden px-3 text-sm',
                    (isPreview || disabled) && 'opacity-50'
                  )}
                >
                  <span className='truncate'>
                    {formatDisplayText(metric.name || '', {
                      accessiblePrefixes,
                      highlightAll: !accessiblePrefixes,
                      workflowSearchHighlight: getMetricSearchHighlight(index, ['name']),
                    })}
                  </span>
                </div>
              </div>
            </div>

            <div key={`description-${metric.id}`} className='flex flex-col gap-1.5'>
              {renderFieldLabel('Description')}
              <div className='relative'>
                {(() => {
                  const fieldState = inputController.fieldHelpers.getFieldState(metric.id)
                  const handlers = inputController.fieldHelpers.createFieldHandlers(
                    metric.id,
                    metric.description || '',
                    (newValue) => updateMetric(metric.id, 'description', newValue)
                  )
                  const tagSelectHandler = inputController.fieldHelpers.createTagSelectHandler(
                    metric.id,
                    (newValue) => updateMetric(metric.id, 'description', newValue)
                  )

                  return (
                    <>
                      <Textarea
                        ref={(el) => {
                          if (el) descriptionInputRefs.current[metric.id] = el
                        }}
                        value={metric.description}
                        onChange={handlers.onChange}
                        onKeyDown={handlers.onKeyDown}
                        onDrop={handlers.onDrop}
                        onDragOver={handlers.onDragOver}
                        onFocus={handlers.onFocus}
                        placeholder='How accurate is the response?'
                        disabled={isPreview || disabled}
                        className={cn(
                          'min-h-[80px] [letter-spacing:inherit] whitespace-pre-wrap text-transparent caret-[var(--text-primary)]'
                        )}
                        rows={3}
                      />
                      <div
                        ref={(el) => {
                          if (el) descriptionOverlayRefs.current[metric.id] = el
                        }}
                        className={cn(
                          'absolute inset-0 overflow-auto bg-transparent px-2 py-2 font-sans text-sm text-[var(--code-foreground)]',
                          !(isPreview || disabled) && 'pointer-events-none'
                        )}
                      >
                        <div className='whitespace-pre-wrap'>
                          {formatDisplayText(metric.description || '', {
                            accessiblePrefixes,
                            highlightAll: !accessiblePrefixes,
                            workflowSearchHighlight: getMetricSearchHighlight(index, [
                              'description',
                            ]),
                          })}
                        </div>
                      </div>
                      {fieldState.showTags && (
                        <TagDropdown
                          visible={fieldState.showTags}
                          onSelect={tagSelectHandler}
                          blockId={blockId}
                          activeSourceBlockId={fieldState.activeSourceBlockId}
                          inputValue={metric.description || ''}
                          cursorPosition={fieldState.cursorPosition}
                          onClose={() => inputController.fieldHelpers.hideFieldDropdowns(metric.id)}
                          inputRef={{
                            current: descriptionInputRefs.current[metric.id] || null,
                          }}
                        />
                      )}
                    </>
                  )
                })()}
              </div>
            </div>

            <MetricTypeFields
              metric={metric}
              disabled={isPreview || disabled}
              onChange={replaceMetric}
            />

            {metric.type === undefined && (
              <div className='grid grid-cols-2 gap-2'>
                <div className='flex flex-col gap-1.5'>
                  {renderFieldLabel('Min Value')}
                  <div className='relative'>
                    <Input
                      type='text'
                      value={metric.range?.min ?? ''}
                      onChange={(e) => updateRange(metric.id, 'min', e.target.value)}
                      onBlur={(e) => handleRangeBlur(metric.id, 'min', e.target.value)}
                      disabled={isPreview || disabled}
                      autoComplete='off'
                      data-form-type='other'
                      name='eval-range-min'
                      className='[letter-spacing:inherit] text-transparent caret-[var(--text-primary)]'
                    />
                    <div className='pointer-events-none absolute inset-0 flex items-center truncate px-2 py-1.5 font-sans text-sm'>
                      {formatDisplayText(String(metric.range?.min ?? ''), {
                        workflowSearchHighlight: getMetricSearchHighlight(index, ['range', 'min']),
                      })}
                    </div>
                  </div>
                </div>
                <div className='flex flex-col gap-1.5'>
                  {renderFieldLabel('Max Value')}
                  <div className='relative'>
                    <Input
                      type='text'
                      value={metric.range?.max ?? ''}
                      onChange={(e) => updateRange(metric.id, 'max', e.target.value)}
                      onBlur={(e) => handleRangeBlur(metric.id, 'max', e.target.value)}
                      disabled={isPreview || disabled}
                      autoComplete='off'
                      data-form-type='other'
                      name='eval-range-max'
                      className='[letter-spacing:inherit] text-transparent caret-[var(--text-primary)]'
                    />
                    <div className='pointer-events-none absolute inset-0 flex items-center truncate px-2 py-1.5 font-sans text-sm'>
                      {formatDisplayText(String(metric.range?.max ?? ''), {
                        workflowSearchHighlight: getMetricSearchHighlight(index, ['range', 'max']),
                      })}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {metricProblems(index).map((problem, problemIndex) => (
              <p key={problemIndex} className='text-caption text-[var(--text-error)]'>
                {problem}
              </p>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}
