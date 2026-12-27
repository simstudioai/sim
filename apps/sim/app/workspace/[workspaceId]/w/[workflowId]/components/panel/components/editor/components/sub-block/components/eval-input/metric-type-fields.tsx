import { Combobox, type ComboboxOption, Input, Label } from '@sim/emcn'
import { Plus, Trash } from '@sim/emcn/icons'
import {
  DEFAULT_MIN_PROBABILITY,
  LABEL_LIMITS,
  SCORE_LEVEL_LIMITS,
} from '@/lib/workflows/evaluator-metrics'
import { CardRowActions } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/card-row-actions'
import { useCardRowEditing } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/hooks/use-card-row-editing'

/** A metric as the editor stores it. A metric without `type` is a legacy number range. */
export interface EvalMetric {
  id: string
  name: string
  description: string
  type?: 'score' | 'passfail' | 'label'
  range?: { min?: number; max?: number }
  levels?: string[]
  minScore?: number
  minProbability?: number
  labels?: string[]
  passLabels?: string[]
}

type MetricKind = NonNullable<EvalMetric['type']> | 'range'

const KIND_LABELS: Record<MetricKind, string> = {
  score: 'Score levels',
  passfail: 'Pass/fail',
  label: 'Label',
  range: 'Number range',
}

const KIND_OPTIONS: ComboboxOption[] = Object.entries(KIND_LABELS).map(([value, label]) => ({
  label,
  value,
}))

function isMetricKind(value: string): value is MetricKind {
  return Object.hasOwn(KIND_LABELS, value)
}

const DEFAULT_LEVELS = ['Poor', 'Fair', 'Good', 'Excellent']

/** A new metric: score levels, the type that works on every model. */
export function createMetric(id: string): EvalMetric {
  return { id, name: '', description: '', type: 'score', levels: DEFAULT_LEVELS }
}

/** The metric with another type, keeping its name and description and dropping the old fields. */
function withKind(metric: EvalMetric, kind: MetricKind): EvalMetric {
  const base = { id: metric.id, name: metric.name, description: metric.description }
  switch (kind) {
    case 'score':
      return { ...base, type: 'score', levels: metric.levels ?? DEFAULT_LEVELS }
    case 'passfail':
      return { ...base, type: 'passfail' }
    case 'label':
      return { ...base, type: 'label', labels: metric.labels ?? [] }
    case 'range':
      return { ...base, range: metric.range ?? { min: 0, max: 1 } }
  }
}

function replaceAt(items: string[], index: number, text: string): string[] {
  return items.map((item, at) => (at === index ? text : item))
}

interface TextListFieldProps {
  title: string
  /** What one row is, for screen readers: `level`, `label`. */
  itemName: string
  /** How a row's text field is announced: `Level`, `Label`. */
  itemLabel: string
  items: string[]
  max: number
  placeholder: (index: number) => string
  numbered?: boolean
  isPreview: boolean
  disabled: boolean
  onEdit: (index: number, text: string) => void
  onRemove: (index: number) => void
  onAdd: () => void
}

/** An ordered list of short texts: score levels or labels. */
function TextListField({
  title,
  itemName,
  itemLabel,
  items,
  max,
  placeholder,
  numbered = false,
  isPreview,
  disabled,
  onEdit,
  onRemove,
  onAdd,
}: TextListFieldProps) {
  const rowEditing = useCardRowEditing(isPreview, disabled)
  return (
    <div className='flex flex-col gap-1.5'>
      <Label className='text-control'>{title}</Label>
      {items.map((item, index) => (
        <div key={index} className='flex items-center gap-2'>
          {numbered && (
            <span className='w-4 text-right text-caption text-[var(--text-muted)] tabular-nums'>
              {index + 1}
            </span>
          )}
          <Input
            value={item}
            aria-label={`${itemLabel} ${index + 1}`}
            onChange={(e) => onEdit(index, e.target.value)}
            placeholder={placeholder(index)}
            disabled={disabled}
            className='min-w-0 flex-1'
          />
          {!rowEditing.hidden && (
            <CardRowActions
              blockedReason={rowEditing.blockedReason}
              actions={[
                {
                  label: `Delete ${itemName} ${index + 1}`,
                  icon: Trash,
                  onClick: () => onRemove(index),
                  destructive: true,
                },
              ]}
            />
          )}
        </div>
      ))}
      {!rowEditing.hidden && (
        <div className='self-start'>
          <CardRowActions
            blockedReason={rowEditing.blockedReason}
            actions={[
              {
                label: `Add ${itemName}`,
                icon: Plus,
                onClick: onAdd,
                disabled: items.length >= max,
                disabledReason: `Up to ${max} ${itemName}s`,
              },
            ]}
          />
        </div>
      )}
    </div>
  )
}

interface MetricTypeFieldsProps {
  metric: EvalMetric
  isPreview: boolean
  disabled: boolean
  onChange: (metric: EvalMetric) => void
}

/** The type picker and the fields of a typed metric; the editor renders a range metric's own fields. */
export function MetricTypeFields({ metric, isPreview, disabled, onChange }: MetricTypeFieldsProps) {
  const kind: MetricKind = metric.type ?? 'range'
  const levels = metric.levels ?? []
  const labels = metric.labels ?? []

  const update = (fields: Partial<EvalMetric>) => {
    const next = { ...metric, ...fields }
    for (const key of Object.keys(fields) as Array<keyof EvalMetric>) {
      if (fields[key] === undefined) delete next[key]
    }
    onChange(next)
  }

  return (
    <>
      <div className='flex flex-col gap-1.5'>
        <Label className='text-control' id={`${metric.id}-type`}>
          Type
        </Label>
        <Combobox
          aria-labelledby={`${metric.id}-type`}
          options={KIND_OPTIONS}
          value={kind}
          onChange={(value) => {
            if (isMetricKind(value) && value !== kind) onChange(withKind(metric, value))
          }}
          disabled={disabled}
        />
      </div>

      {kind === 'score' && (
        <>
          <TextListField
            title='Levels, lowest first'
            itemName='level'
            itemLabel='Level'
            items={levels}
            max={SCORE_LEVEL_LIMITS.max}
            placeholder={(index) => `What level ${index + 1} means`}
            numbered
            isPreview={isPreview}
            disabled={disabled}
            onEdit={(index, text) => update({ levels: replaceAt(levels, index, text) })}
            onRemove={(index) => {
              const removedLevel = index + 1
              const { minScore } = metric
              update({
                levels: levels.filter((_, at) => at !== index),
                // The passing rule follows its level; removing that level clears it.
                minScore:
                  minScore === undefined || minScore === removedLevel
                    ? undefined
                    : minScore > removedLevel
                      ? minScore - 1
                      : minScore,
              })
            }}
            onAdd={() => update({ levels: [...levels, ''] })}
          />
          <div className='flex flex-col gap-1.5'>
            <Label className='text-control' id={`${metric.id}-min-score`}>
              Passing level
            </Label>
            <Combobox
              aria-labelledby={`${metric.id}-min-score`}
              options={[
                { label: 'None', value: '' },
                ...levels.map((level, index) => ({
                  label: `${index + 1} ${level}`.trim(),
                  value: String(index + 1),
                })),
              ]}
              value={metric.minScore === undefined ? '' : String(metric.minScore)}
              onChange={(value) => update({ minScore: value === '' ? undefined : Number(value) })}
              disabled={disabled}
            />
          </div>
        </>
      )}

      {kind === 'passfail' && (
        <div className='flex flex-col gap-1.5'>
          <Label className='text-control' htmlFor={`${metric.id}-min-probability`}>
            Passing probability
          </Label>
          <Input
            id={`${metric.id}-min-probability`}
            type='number'
            min={0}
            max={1}
            step={0.05}
            value={metric.minProbability ?? ''}
            placeholder={String(DEFAULT_MIN_PROBABILITY)}
            onChange={(e) =>
              update({
                minProbability: e.target.value === '' ? undefined : Number(e.target.value),
              })
            }
            disabled={disabled}
          />
        </div>
      )}

      {kind === 'label' && (
        <>
          <TextListField
            title='Labels'
            itemName='label'
            itemLabel='Label'
            items={labels}
            max={LABEL_LIMITS.max}
            placeholder={(index) => `Label ${index + 1}`}
            isPreview={isPreview}
            disabled={disabled}
            onEdit={(index, text) =>
              update({
                labels: replaceAt(labels, index, text),
                passLabels: metric.passLabels?.map((label) =>
                  label === labels[index] ? text : label
                ),
              })
            }
            onRemove={(index) => {
              const passLabels = metric.passLabels?.filter((label) => label !== labels[index])
              update({
                labels: labels.filter((_, at) => at !== index),
                passLabels: passLabels?.length ? passLabels : undefined,
              })
            }}
            onAdd={() => update({ labels: [...labels, ''] })}
          />
          <div className='flex flex-col gap-1.5'>
            <Label className='text-control' id={`${metric.id}-pass-labels`}>
              Passing labels
            </Label>
            <Combobox
              aria-labelledby={`${metric.id}-pass-labels`}
              options={labels
                .filter((label) => label.trim() !== '')
                .map((label) => ({ label, value: label }))}
              multiSelect
              multiSelectValues={metric.passLabels ?? []}
              onMultiSelectChange={(values) =>
                update({ passLabels: values.length ? values : undefined })
              }
              placeholder='None'
              disabled={disabled}
            />
          </div>
        </>
      )}
    </>
  )
}
