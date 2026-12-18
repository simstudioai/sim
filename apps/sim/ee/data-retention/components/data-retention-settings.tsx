'use client'

import { type ReactNode, useState } from 'react'
import {
  Checkbox,
  Chip,
  ChipConfirmModal,
  ChipDropdown,
  ChipInput,
  ChipSelect,
  ChipSwitch,
  ChipTag,
  Info,
  OverflowText,
  Search,
  toast,
} from '@sim/emcn'
import { ArrowLeft, Plus } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { CustomPatternsEditor } from '@/components/pii/custom-patterns-editor'
import { saveDiscardActions } from '@/components/settings/save-discard-actions'
import type { SettingsAction } from '@/components/settings/settings-header'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import type { RetentionOverride } from '@/lib/api/contracts/primitives'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import {
  type CustomPiiPattern,
  emptyPiiStages,
  getEntityGroupsForLanguage,
  isEntitySupportedForLanguage,
  normalizeRuleStages,
  PII_LANGUAGES,
  PII_STAGE_META,
  PII_STAGES,
  type PIIEntityType,
  type PIILanguage,
  type PiiStageKey,
  type PiiStagePolicy,
  type PiiStages,
} from '@/lib/guardrails/pii-entities'
import { SettingsEmptyState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import {
  RESOURCE_LIST_STACK,
  SettingsResourceRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import {
  MAX_RETENTION_DAYS,
  MIN_RETENTION_DAYS,
  type PiiOverride,
  type RetentionState,
  retentionChanges,
  toRetentionHours,
} from '@/ee/data-retention/changes'
import {
  type DataRetentionResponse,
  useOrganizationRetention,
  useUpdateOrganizationRetention,
} from '@/ee/data-retention/hooks/data-retention'
import { useWorkspacesQuery, type WorkspaceSummary } from '@/hooks/queries/workspace'

const logger = createLogger('DataRetentionSettings')

/** Sentinel `RetentionSelect` value meaning "inherit the org-level value". */
const INHERIT = 'inherit'

const DAY_OPTIONS = [
  { value: '1', label: '1 day' },
  { value: '3', label: '3 days' },
  { value: '7', label: '7 days' },
  { value: '14', label: '14 days' },
  { value: '30', label: '30 days' },
  { value: '60', label: '60 days' },
  { value: '90', label: '90 days' },
  { value: '180', label: '180 days' },
  { value: '365', label: '1 year' },
  { value: '1825', label: '5 years' },
  { value: 'never', label: 'Forever' },
] as const

/**
 * Unified editable shape for one retention policy — the organization default
 * (`isOrgDefault`) or a workspace override. Retention fields hold
 * `RetentionSelect` values; for overrides `INHERIT` means "use the org value".
 * `piiOverride` gates the PII grid (always on for the org default; toggled by
 * the inherit/override switch for workspace overrides).
 */
interface PolicyDraft {
  isOrgDefault: boolean
  workspaceIds: string[]
  logDays: string
  softDeleteDays: string
  taskCleanupDays: string
  unusedDocumentReviewDays: string
  detachedSourceDays: string
  /** These are null for a workspace override, and where the organization does not have meeting notes. */
  transcriptDays: string | null
  deletedMeetingDays: string | null
  piiOverride: boolean
  piiStages: PiiStages
}

interface EditingPolicy {
  draft: PolicyDraft
  original: PolicyDraft
  isNew: boolean
}

/**
 * Hours → display days, clamped to the contract's range. Sub-day values would
 * otherwise round to `0` and be re-sent as `0`, wedging every save on the page.
 */
function clampDisplayDays(hours: number): string {
  const days = Math.round(hours / 24)
  return String(Math.min(MAX_RETENTION_DAYS, Math.max(MIN_RETENTION_DAYS, days)))
}

function hoursToDisplayDays(hours: number | null): string {
  if (hours === null) return 'never'
  return clampDisplayDays(hours)
}

/** Override field: `INHERIT` ⇄ undefined, `'never'` ⇄ null (forever), day count ⇄ hours. */
function hoursToOverrideValue(hours: number | null | undefined): string {
  if (hours === undefined) return INHERIT
  if (hours === null) return 'never'
  return clampDisplayDays(hours)
}

function overrideValueToHours(value: string): number | null | undefined {
  if (value === INHERIT) return undefined
  if (value === 'never') return null
  return toRetentionHours(value)
}

/**
 * Builds a workspace override from the editable fields, starting from the override being replaced so
 * fields this form does not edit (such as the API-only `fileVersionRetentionHours`) survive a save.
 */
function buildRetentionOverride(
  workspaceId: string,
  draft: PolicyDraft,
  existing: RetentionOverride | undefined
): RetentionOverride | null {
  const override: RetentionOverride = { ...existing, workspaceId }
  const edited = {
    logRetentionHours: overrideValueToHours(draft.logDays),
    softDeleteRetentionHours: overrideValueToHours(draft.softDeleteDays),
    taskCleanupHours: overrideValueToHours(draft.taskCleanupDays),
    unusedDocumentReviewHours: overrideValueToHours(draft.unusedDocumentReviewDays),
    detachedConnectorDocumentRetentionHours: overrideValueToHours(draft.detachedSourceDays),
  }
  for (const [field, hours] of Object.entries(edited) as [
    keyof typeof edited,
    number | null | undefined,
  ][]) {
    if (hours === undefined) delete override[field]
    else override[field] = hours
  }
  return Object.keys(override).length > 1 ? override : null
}

/** Stable serialization of a stage set for dirty-detection. */
function serializeStages(
  stages: PiiStages
): Array<[PiiStageKey, boolean, string[], PIILanguage, CustomPiiPattern[]]> {
  return PII_STAGES.map((key) => {
    const policy = stages[key]
    return [
      key,
      policy.enabled,
      [...policy.entityTypes].sort(),
      policy.language,
      policy.customPatterns ?? [],
    ] as [PiiStageKey, boolean, string[], PIILanguage, CustomPiiPattern[]]
  })
}

function normalizePolicyDraft(draft: PolicyDraft): string {
  return JSON.stringify({
    isOrgDefault: draft.isOrgDefault,
    workspaceIds: [...draft.workspaceIds].sort(),
    logDays: draft.logDays,
    softDeleteDays: draft.softDeleteDays,
    taskCleanupDays: draft.taskCleanupDays,
    unusedDocumentReviewDays: draft.unusedDocumentReviewDays,
    detachedSourceDays: draft.detachedSourceDays,
    transcriptDays: draft.transcriptDays,
    deletedMeetingDays: draft.deletedMeetingDays,
    piiOverride: draft.piiOverride,
    piiStages: draft.piiOverride ? serializeStages(draft.piiStages) : [],
  })
}

/** A stage is "on" iff it has at least one entity type or custom pattern. */
function stageHasContent(policy: PiiStagePolicy): boolean {
  return policy.entityTypes.length > 0 || (policy.customPatterns?.length ?? 0) > 0
}

function anyStageHasContent(stages: PiiStages): boolean {
  return PII_STAGES.some((key) => stageHasContent(stages[key]))
}

/** Prune entity selections that the chosen language has no recognizer for. */
function pruneEntitiesForLanguage(entityTypes: string[], language: PIILanguage): string[] {
  return entityTypes.filter((t) => isEntitySupportedForLanguage(t as PIIEntityType, language))
}

/** Row-summary fragment, e.g. "Input 3 · Outputs off · Logs 5". */
function stageSummary(stages: PiiStages): string {
  const short: Record<PiiStageKey, string> = {
    input: 'Input',
    blockOutputs: 'Outputs',
    logs: 'Logs',
  }
  return PII_STAGES.map((key) => {
    const policy = stages[key]
    const count = policy.entityTypes.length + (policy.customPatterns?.length ?? 0)
    return `${short[key]} ${stageHasContent(policy) ? count : 'off'}`
  }).join(' · ')
}

/** Row-summary label for a retention field driven by stored hours. */
function retentionLabel(hours: number | null | undefined, neverLabel = 'forever'): string {
  if (hours === undefined) return 'inherited'
  if (hours === null) return neverLabel
  return `${Math.round(hours / 24)}d`
}

/** Row-summary label for a retention field driven by a `RetentionSelect` day value. */
function dayValueLabel(days: string, neverLabel = 'forever'): string {
  if (days === 'never') return neverLabel
  if (!days) return '—'
  return `${days}d`
}

function isShorterRetention(days: string, savedDays: string | null): boolean {
  if (days === 'never' || savedDays === null) return false
  return savedDays === 'never' || Number(days) < Number(savedDays)
}

interface RetentionSelectProps {
  value: string
  onChange: (value: string) => void
  /** Prepend an "Inherit from organization" option (workspace-override fields). */
  allowInherit?: boolean
  /** Label of the `'never'` option, for a policy where no period means it is off. */
  neverLabel?: string
}

function RetentionSelect({
  value,
  onChange,
  allowInherit = false,
  neverLabel,
}: RetentionSelectProps) {
  const base = DAY_OPTIONS.map((o) => ({
    value: o.value,
    label: o.value === 'never' && neverLabel ? neverLabel : o.label,
  }))
  const withInherit = allowInherit
    ? [{ value: INHERIT, label: 'Inherit from organization' }, ...base]
    : base
  const isKnown = value === INHERIT || DAY_OPTIONS.some((o) => o.value === value)
  const options = isKnown
    ? withInherit
    : [...withInherit, { value, label: `${value} days (custom)` }]

  return <ChipSelect value={value} onChange={onChange} options={options} align='start' />
}

interface EntityCheckboxGridProps {
  groups: ReadonlyArray<{
    label: string
    entities: ReadonlyArray<{ value: PIIEntityType; label: string }>
  }>
  selected: string[]
  onChange: (entityTypes: string[]) => void
  /** Optional control rendered directly beneath the search row (e.g. language). */
  belowSearch?: ReactNode
}

function EntityCheckboxGrid({
  groups: sourceGroups,
  selected,
  onChange,
  belowSearch,
}: EntityCheckboxGridProps) {
  const [search, setSearch] = useState('')
  const query = search.trim().toLowerCase()

  const groups = sourceGroups
    .map((group) => ({
      label: group.label,
      entities: query
        ? group.entities.filter(
            (e) => e.label.toLowerCase().includes(query) || e.value.toLowerCase().includes(query)
          )
        : group.entities,
    }))
    .filter((group) => group.entities.length > 0)

  function toggle(value: string) {
    onChange(selected.includes(value) ? selected.filter((v) => v !== value) : [...selected, value])
  }

  return (
    <div className='flex flex-col gap-3'>
      <ChipInput
        icon={Search}
        placeholder='Search PII types...'
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        className='w-full'
      />
      {belowSearch}
      <div className='flex flex-col gap-3'>
        {groups.map((group) => (
          <div key={group.label} className='flex flex-col gap-1.5'>
            <span className='text-[var(--text-muted)] text-small'>{group.label}</span>
            <div className='grid grid-cols-2 gap-x-2 gap-y-0.5'>
              {group.entities.map((entity) => {
                const checkboxId = `pii-${entity.value}`
                return (
                  <label
                    key={entity.value}
                    htmlFor={checkboxId}
                    className='flex cursor-pointer items-center gap-2 rounded-md px-2 py-[5px] transition-colors hover-hover:bg-[var(--surface-active)]'
                  >
                    <Checkbox
                      id={checkboxId}
                      checked={selected.includes(entity.value)}
                      onCheckedChange={() => toggle(entity.value)}
                    />
                    <OverflowText label={entity.label} className='text-sm' />
                  </label>
                )
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

interface PiiLanguageSelectProps {
  value: PIILanguage
  onChange: (language: PIILanguage) => void
}

function PiiLanguageSelect({ value, onChange }: PiiLanguageSelectProps) {
  return (
    <ChipSelect
      value={value}
      onChange={(language) => onChange(language as PIILanguage)}
      options={PII_LANGUAGES.map((l) => ({ value: l.value, label: l.label }))}
      align='start'
    />
  )
}

interface PiiStagePanelProps {
  stageKey: PiiStageKey
  description: string
  value: PiiStagePolicy
  onChange: (next: PiiStagePolicy) => void
}

/**
 * The config body for the currently-selected redaction stage (tab panel). The
 * stage is "on" purely by virtue of having entity types selected — `enabled` is
 * kept in sync with that, so there is no separate toggle.
 */
function PiiStagePanel({ stageKey, description, value, onChange }: PiiStagePanelProps) {
  // Block outputs run in-flight on large payloads, so they are restricted to the
  // regex/checksum recognizers (no spaCy NER) — see the server fast path.
  const groups = getEntityGroupsForLanguage(value.language, {
    regexOnly: stageKey === 'blockOutputs',
  })

  function update(patch: Partial<PiiStagePolicy>) {
    const merged = { ...value, ...patch }
    const enabled = merged.entityTypes.length > 0 || (merged.customPatterns?.length ?? 0) > 0
    onChange({ ...merged, enabled })
  }

  return (
    <div className='flex flex-col gap-4'>
      <span className='text-[var(--text-muted)] text-small'>{description}</span>

      <div className='flex flex-col gap-2'>
        <div className='flex items-center gap-1.5'>
          <span className='text-[var(--text-muted)] text-small'>Entity types</span>
          <Info side='top' align='start'>
            US Social Security Number, US bank account number, and Date or time often redact more
            than intended.
          </Info>
        </div>
        <EntityCheckboxGrid
          groups={groups}
          selected={value.entityTypes}
          onChange={(entityTypes) => update({ entityTypes })}
          belowSearch={
            <div className='flex items-center justify-between gap-3'>
              <span className='text-[var(--text-muted)] text-small'>Language</span>
              <PiiLanguageSelect
                value={value.language}
                onChange={(language) =>
                  update({
                    language,
                    entityTypes: pruneEntitiesForLanguage(value.entityTypes, language),
                  })
                }
              />
            </div>
          }
        />
      </div>

      <div className='flex flex-col gap-2'>
        <div className='flex items-center gap-1.5'>
          <span className='text-[var(--text-muted)] text-small'>Custom patterns</span>
          <Info side='top' align='start'>
            Redact anything a regular expression can match (employee ids, internal urls, ticket
            numbers). Each match is replaced with its replacement text, wrapped in angle brackets
            (e.g. EMPLOYEE_ID → &lt;EMPLOYEE_ID&gt;).
          </Info>
        </div>
        <CustomPatternsEditor
          patterns={value.customPatterns ?? []}
          onChange={(customPatterns) => update({ customPatterns })}
        />
      </div>
    </div>
  )
}

interface PolicyDetailProps {
  draft: PolicyDraft
  original: PolicyDraft
  isNew: boolean
  changed: boolean
  isSaving: boolean
  canRemove: boolean
  workspaceOptions: { value: string; label: string }[]
  onChange: (draft: PolicyDraft) => void
  onBack: () => void
  onDiscard: () => void
  onSave: () => void
  onRemove: () => void
}

function PolicyDetail({
  draft,
  original,
  isNew,
  changed,
  isSaving,
  canRemove,
  workspaceOptions,
  onChange,
  onBack,
  onDiscard,
  onSave,
  onRemove,
}: PolicyDetailProps) {
  const isOrg = draft.isOrgDefault
  const showPiiGrid = isOrg || draft.piiOverride
  const [activeStage, setActiveStage] = useState<PiiStageKey>(
    () =>
      PII_STAGE_META.find((s) => stageHasContent(draft.piiStages[s.key]))?.key ??
      PII_STAGE_META[0].key
  )
  const [showRemoveConfirm, setShowRemoveConfirm] = useState(false)
  const activeStageMeta = PII_STAGE_META.find((s) => s.key === activeStage) ?? PII_STAGE_META[0]
  const title = isOrg
    ? 'Organization defaults'
    : isNew
      ? 'Add workspace override'
      : 'Edit workspace override'
  const description = isOrg
    ? 'Applied to every workspace without its own override.'
    : 'Overrides the organization defaults for the selected workspaces.'

  return (
    <>
      <SettingsPanel
        back={{ text: 'Data retention', icon: ArrowLeft, onSelect: onBack }}
        title={title}
        description={description}
        actions={[
          ...saveDiscardActions({
            dirty: changed,
            saving: isSaving,
            onSave,
            onDiscard,
            saveDisabled: !isOrg && draft.workspaceIds.length === 0,
          }),
          ...(canRemove
            ? [
                {
                  id: 'delete',
                  text: 'Remove override',
                  onSelect: () => setShowRemoveConfirm(true),
                  disabled: isSaving,
                } satisfies SettingsAction,
              ]
            : []),
        ]}
      >
        <fieldset disabled={isSaving} className='flex min-w-0 flex-col gap-7'>
          {!isOrg && (
            <SettingsSection label='Workspaces'>
              <div className='flex items-center justify-between gap-3'>
                <span className='min-w-0 text-[var(--text-muted)] text-small'>
                  {draft.workspaceIds.length > 0
                    ? `Overrides ${draft.workspaceIds.length} workspace${draft.workspaceIds.length === 1 ? '' : 's'}`
                    : 'Select the workspaces this override applies to'}
                </span>
                <ChipDropdown
                  multiple
                  showAllOption={false}
                  allLabel='Select workspaces'
                  value={draft.workspaceIds}
                  onChange={(workspaceIds) => onChange({ ...draft, workspaceIds })}
                  options={workspaceOptions}
                  className='shrink-0'
                />
              </div>
            </SettingsSection>
          )}

          <SettingsSection label='Retention'>
            <div className='flex flex-col gap-3'>
              <div className='flex items-center justify-between gap-3'>
                <span className='text-[var(--text-muted)] text-small'>Log retention</span>
                <RetentionSelect
                  allowInherit={!isOrg}
                  value={draft.logDays}
                  onChange={(logDays) => onChange({ ...draft, logDays })}
                />
              </div>
              <div className='flex items-center justify-between gap-3'>
                <span className='text-[var(--text-muted)] text-small'>Soft deletion cleanup</span>
                <RetentionSelect
                  allowInherit={!isOrg}
                  value={draft.softDeleteDays}
                  onChange={(softDeleteDays) => onChange({ ...draft, softDeleteDays })}
                />
              </div>
              <div className='flex items-center justify-between gap-3'>
                <span className='text-[var(--text-muted)] text-small'>Task cleanup</span>
                <RetentionSelect
                  allowInherit={!isOrg}
                  value={draft.taskCleanupDays}
                  onChange={(taskCleanupDays) => onChange({ ...draft, taskCleanupDays })}
                />
              </div>
              <div className='flex items-center justify-between gap-3'>
                <div className='flex flex-col gap-1'>
                  <span className='text-[var(--text-muted)] text-small'>
                    Unused document review
                  </span>
                  {draft.unusedDocumentReviewDays !== 'never' &&
                    draft.unusedDocumentReviewDays !== INHERIT && (
                      <p className='text-[var(--text-muted)] text-caption'>
                        Uploads nobody uses are sent for review weekly, then archived after 30 days
                        without an answer.
                      </p>
                    )}
                </div>
                <RetentionSelect
                  allowInherit={!isOrg}
                  neverLabel='Off'
                  value={draft.unusedDocumentReviewDays}
                  onChange={(unusedDocumentReviewDays) =>
                    onChange({ ...draft, unusedDocumentReviewDays })
                  }
                />
              </div>
              <div className='flex items-center justify-between gap-3'>
                <div className='flex flex-col gap-1'>
                  <span className='text-[var(--text-muted)] text-small'>
                    Disconnected documents
                  </span>
                  {draft.detachedSourceDays !== 'never' && draft.detachedSourceDays !== INHERIT && (
                    <p className='text-[var(--text-muted)] text-caption'>
                      Kept documents are hidden, then deleted unless restored.
                    </p>
                  )}
                </div>
                <RetentionSelect
                  allowInherit={!isOrg}
                  neverLabel='Off'
                  value={draft.detachedSourceDays}
                  onChange={(detachedSourceDays) => onChange({ ...draft, detachedSourceDays })}
                />
              </div>
              {draft.transcriptDays !== null && (
                <div className='flex items-center justify-between gap-3'>
                  <div className='flex flex-col gap-1'>
                    <span className='text-[var(--text-muted)] text-small'>Meeting transcripts</span>
                    {isShorterRetention(draft.transcriptDays, original.transcriptDays) && (
                      <p className='text-[var(--text-error)] text-caption'>
                        Transcripts of older meetings will be permanently deleted.
                      </p>
                    )}
                  </div>
                  <RetentionSelect
                    value={draft.transcriptDays}
                    onChange={(transcriptDays) => onChange({ ...draft, transcriptDays })}
                  />
                </div>
              )}
              {draft.deletedMeetingDays !== null && (
                <div className='flex items-center justify-between gap-3'>
                  <div className='flex flex-col gap-1'>
                    <span className='text-[var(--text-muted)] text-small'>Deleted meetings</span>
                    {isShorterRetention(draft.deletedMeetingDays, original.deletedMeetingDays) && (
                      <p className='text-[var(--text-error)] text-caption'>
                        Older deleted meetings will be permanently deleted.
                      </p>
                    )}
                  </div>
                  <RetentionSelect
                    value={draft.deletedMeetingDays}
                    onChange={(deletedMeetingDays) => onChange({ ...draft, deletedMeetingDays })}
                  />
                </div>
              )}
            </div>
          </SettingsSection>

          <SettingsSection
            label='PII redaction'
            action={
              showPiiGrid ? (
                <Chip
                  onClick={() =>
                    onChange({
                      ...draft,
                      piiStages: {
                        ...draft.piiStages,
                        [activeStage]: {
                          ...draft.piiStages[activeStage],
                          entityTypes: [],
                          // Clearing entity types leaves any custom patterns intact,
                          // so the stage stays enabled while patterns remain.
                          enabled: (draft.piiStages[activeStage].customPatterns?.length ?? 0) > 0,
                        },
                      },
                    })
                  }
                  disabled={draft.piiStages[activeStage].entityTypes.length === 0}
                >
                  Deselect all
                </Chip>
              ) : undefined
            }
          >
            <div className='flex flex-col gap-4'>
              {!isOrg && (
                <div className='flex items-center justify-between gap-3'>
                  <span className='text-[var(--text-muted)] text-small'>
                    Inherit the organization defaults or set workspace-specific redaction
                  </span>
                  <ChipSwitch
                    value={draft.piiOverride ? 'override' : 'inherit'}
                    onChange={(mode) => onChange({ ...draft, piiOverride: mode === 'override' })}
                    aria-label='PII redaction override mode'
                    options={[
                      { value: 'inherit', label: 'Inherit' },
                      { value: 'override', label: 'Override' },
                    ]}
                  />
                </div>
              )}
              {!isOrg && draft.piiOverride && (
                <span className='text-[var(--text-muted)] text-caption'>
                  Replaces all of the organization’s redaction settings for this workspace.
                </span>
              )}
              {showPiiGrid && (
                <>
                  <ChipSwitch
                    value={activeStage}
                    onChange={setActiveStage}
                    aria-label='Redaction stage'
                    options={PII_STAGE_META.map((stage) => ({
                      value: stage.key,
                      label: stage.label,
                    }))}
                  />
                  <PiiStagePanel
                    stageKey={activeStage}
                    description={activeStageMeta.description}
                    value={draft.piiStages[activeStage]}
                    onChange={(next) =>
                      onChange({
                        ...draft,
                        piiStages: { ...draft.piiStages, [activeStage]: next },
                      })
                    }
                  />
                </>
              )}
            </div>
          </SettingsSection>
        </fieldset>
      </SettingsPanel>

      <ChipConfirmModal
        open={showRemoveConfirm}
        onOpenChange={setShowRemoveConfirm}
        title='Remove override'
        text={[
          'This removes the retention and PII redaction override for ',
          {
            text:
              draft.workspaceIds.length === 1
                ? 'this workspace'
                : `these ${draft.workspaceIds.length} workspaces`,
            bold: true,
          },
          { text: '. They will fall back to the organization defaults.', error: true },
        ]}
        confirm={{
          label: 'Remove override',
          onClick: onRemove,
          pending: isSaving,
          pendingLabel: 'Removing...',
        }}
      />
    </>
  )
}

interface DataRetentionSettingsProps {
  organizationId: string
}

interface DataRetentionFormProps {
  initialData: DataRetentionResponse
  orgId: string
  workspaces: WorkspaceSummary[]
}

function DataRetentionForm({ initialData: data, orgId, workspaces }: DataRetentionFormProps) {
  const updateMutation = useUpdateOrganizationRetention()
  const workspaceOptions = workspaces
    .filter((w) => w.organizationId === orgId)
    .map((w) => ({ value: w.id, label: w.name }))
  const workspaceName = (id: string) =>
    workspaceOptions.find((w) => w.value === id)?.label ?? 'Unknown workspace'

  const [logDays, setLogDays] = useState(() => hoursToDisplayDays(data.effective.logRetentionHours))
  const [softDeleteDays, setSoftDeleteDays] = useState(() =>
    hoursToDisplayDays(data.effective.softDeleteRetentionHours)
  )
  const [taskCleanupDays, setTaskCleanupDays] = useState(() =>
    hoursToDisplayDays(data.effective.taskCleanupHours)
  )
  const [unusedDocumentReviewDays, setUnusedDocumentReviewDays] = useState(() =>
    hoursToDisplayDays(data.effective.unusedDocumentReviewHours)
  )
  const [detachedSourceDays, setDetachedSourceDays] = useState(() =>
    hoursToDisplayDays(data.effective.detachedConnectorDocumentRetentionHours)
  )
  const [transcriptDays, setTranscriptDays] = useState(() => {
    const hours = data.configured.meetingTranscriptRetentionHours
    return hours === undefined ? null : hoursToDisplayDays(hours)
  })
  const [deletedMeetingDays, setDeletedMeetingDays] = useState(() => {
    const hours = data.configured.deletedMeetingRetentionHours
    return hours === undefined ? null : hoursToDisplayDays(hours)
  })
  const [defaultPii, setDefaultPii] = useState<Omit<PiiOverride, 'workspaceId'> | null>(() => {
    const defaultRule = data.configured.piiRedaction?.rules?.find(
      (rule) => rule.workspaceId === null
    )
    return defaultRule ? { id: defaultRule.id, stages: normalizeRuleStages(defaultRule) } : null
  })
  const [piiOverrides, setPiiOverrides] = useState<PiiOverride[]>(() =>
    (data.configured.piiRedaction?.rules ?? [])
      .filter((rule) => rule.workspaceId !== null)
      .map((rule) => ({
        id: rule.id,
        workspaceId: rule.workspaceId as string,
        stages: normalizeRuleStages(rule),
      }))
  )
  const [overrides, setOverrides] = useState<RetentionOverride[]>(
    () => data.configured.retentionOverrides ?? []
  )
  const [editing, setEditing] = useState<EditingPolicy | null>(null)

  const editingChanged =
    editing !== null &&
    normalizePolicyDraft(editing.draft) !== normalizePolicyDraft(editing.original)
  const guard = useSettingsUnsavedGuard({
    isDirty: editingChanged,
    navigationBlocked: updateMutation.isPending,
    onDiscard: handleDiscard,
  })

  const overrideWorkspaceIds = Array.from(
    new Set([...overrides.map((o) => o.workspaceId), ...piiOverrides.map((p) => p.workspaceId)])
  ).sort((a, b) => workspaceName(a).localeCompare(workspaceName(b)))
  const takenWorkspaceIds = new Set(overrideWorkspaceIds)
  const freeWorkspaces = workspaceOptions.filter((w) => !takenWorkspaceIds.has(w.value))

  /** Options for the detail workspace picker — excludes workspaces taken by OTHER overrides. */
  function workspacePickerOptions(draft: PolicyDraft): { value: string; label: string }[] {
    const others = new Set(overrideWorkspaceIds.filter((id) => !draft.workspaceIds.includes(id)))
    return workspaceOptions.filter((w) => !others.has(w.value))
  }

  function orgRowSummary(): string {
    const parts = [
      `Log ${dayValueLabel(logDays)}`,
      `Soft-delete ${dayValueLabel(softDeleteDays)}`,
      `Task ${dayValueLabel(taskCleanupDays)}`,
      `Unused document review ${dayValueLabel(unusedDocumentReviewDays, 'off')}`,
      `Disconnected documents ${dayValueLabel(detachedSourceDays, 'off')}`,
      ...(transcriptDays === null ? [] : [`Transcripts ${dayValueLabel(transcriptDays)}`]),
      ...(deletedMeetingDays === null
        ? []
        : [`Deleted meetings ${dayValueLabel(deletedMeetingDays)}`]),
    ]
    parts.push(
      defaultPii && anyStageHasContent(defaultPii.stages)
        ? `PII: ${stageSummary(defaultPii.stages)}`
        : 'No PII'
    )
    return parts.join(' · ')
  }

  function overrideRowSummary(workspaceId: string): string {
    const ov = overrides.find((o) => o.workspaceId === workspaceId)
    const pii = piiOverrides.find((p) => p.workspaceId === workspaceId)
    const parts = [
      `Log ${retentionLabel(ov?.logRetentionHours)}`,
      `Soft-delete ${retentionLabel(ov?.softDeleteRetentionHours)}`,
      `Task ${retentionLabel(ov?.taskCleanupHours)}`,
      `Unused document review ${retentionLabel(ov?.unusedDocumentReviewHours, 'off')}`,
      `Disconnected documents ${retentionLabel(ov?.detachedConnectorDocumentRetentionHours, 'off')}`,
    ]
    parts.push(pii ? `PII: ${stageSummary(pii.stages)}` : 'PII inherited')
    return parts.join(' · ')
  }

  async function persist(next: RetentionState) {
    if (!orgId) return
    await updateMutation.mutateAsync({ orgId, settings: retentionChanges(snapshot(), next) })
    setLogDays(next.logDays)
    setSoftDeleteDays(next.softDeleteDays)
    setTaskCleanupDays(next.taskCleanupDays)
    setUnusedDocumentReviewDays(next.unusedDocumentReviewDays)
    setDetachedSourceDays(next.detachedSourceDays)
    setTranscriptDays(next.transcriptDays)
    setDeletedMeetingDays(next.deletedMeetingDays)
    setOverrides(next.overrides)
    setDefaultPii(next.defaultPii)
    setPiiOverrides(next.piiOverrides)
  }

  function snapshot(): RetentionState {
    return {
      logDays,
      softDeleteDays,
      taskCleanupDays,
      unusedDocumentReviewDays,
      detachedSourceDays,
      transcriptDays,
      deletedMeetingDays,
      defaultPii,
      piiOverrides,
      overrides,
    }
  }

  function openEditOrg() {
    const draft: PolicyDraft = {
      isOrgDefault: true,
      workspaceIds: [],
      logDays,
      softDeleteDays,
      taskCleanupDays,
      unusedDocumentReviewDays,
      detachedSourceDays,
      transcriptDays,
      deletedMeetingDays,
      piiOverride: true,
      piiStages: defaultPii?.stages ?? emptyPiiStages(),
    }
    setEditing({ draft, original: draft, isNew: false })
  }

  function openAddOverride() {
    if (freeWorkspaces.length === 0) return
    const draft: PolicyDraft = {
      isOrgDefault: false,
      workspaceIds: [],
      logDays: INHERIT,
      softDeleteDays: INHERIT,
      taskCleanupDays: INHERIT,
      unusedDocumentReviewDays: INHERIT,
      detachedSourceDays: INHERIT,
      transcriptDays: null,
      deletedMeetingDays: null,
      piiOverride: false,
      piiStages: emptyPiiStages(),
    }
    setEditing({ draft, original: draft, isNew: true })
  }

  function openEditOverride(workspaceId: string) {
    const ov = overrides.find((o) => o.workspaceId === workspaceId)
    const pii = piiOverrides.find((p) => p.workspaceId === workspaceId)
    const draft: PolicyDraft = {
      isOrgDefault: false,
      workspaceIds: [workspaceId],
      logDays: hoursToOverrideValue(ov?.logRetentionHours),
      softDeleteDays: hoursToOverrideValue(ov?.softDeleteRetentionHours),
      taskCleanupDays: hoursToOverrideValue(ov?.taskCleanupHours),
      unusedDocumentReviewDays: hoursToOverrideValue(ov?.unusedDocumentReviewHours),
      detachedSourceDays: hoursToOverrideValue(ov?.detachedConnectorDocumentRetentionHours),
      transcriptDays: null,
      deletedMeetingDays: null,
      piiOverride: Boolean(pii),
      piiStages: pii?.stages ?? emptyPiiStages(),
    }
    setEditing({ draft, original: draft, isNew: false })
  }

  function closeEditing() {
    setEditing(null)
  }

  function handleDiscard() {
    if (editing) setEditing({ ...editing, draft: editing.original })
  }

  async function savePolicy() {
    if (!editing || updateMutation.isPending) return
    const draft = editing.draft
    try {
      if (draft.isOrgDefault) {
        await persist({
          ...snapshot(),
          logDays: draft.logDays,
          softDeleteDays: draft.softDeleteDays,
          taskCleanupDays: draft.taskCleanupDays,
          unusedDocumentReviewDays: draft.unusedDocumentReviewDays,
          detachedSourceDays: draft.detachedSourceDays,
          transcriptDays: draft.transcriptDays,
          deletedMeetingDays: draft.deletedMeetingDays,
          defaultPii: anyStageHasContent(draft.piiStages)
            ? {
                id: defaultPii?.id ?? generateId(),
                stages: draft.piiStages,
              }
            : null,
        })
        closeEditing()
        toast.success('Organization defaults saved.')
        return
      }

      const ids = draft.workspaceIds
      if (ids.length === 0) return
      const clearIds = new Set([...editing.original.workspaceIds, ...ids])
      const nextOverrides = overrides.filter((o) => !clearIds.has(o.workspaceId))
      const nextPiiOverrides = piiOverrides.filter((p) => !clearIds.has(p.workspaceId))
      /** An edited override moved to another workspace keeps what only the API can set. */
      const replacedOverride =
        editing.original.workspaceIds.length === 1
          ? overrides.find((o) => o.workspaceId === editing.original.workspaceIds[0])
          : undefined
      for (const workspaceId of ids) {
        const ov = buildRetentionOverride(
          workspaceId,
          draft,
          overrides.find((o) => o.workspaceId === workspaceId) ?? replacedOverride
        )
        if (ov) nextOverrides.push(ov)
        if (draft.piiOverride) {
          const existing = piiOverrides.find((p) => p.workspaceId === workspaceId)
          nextPiiOverrides.push({
            id: existing?.id ?? generateId(),
            workspaceId,
            stages: draft.piiStages,
          })
        }
      }
      await persist({
        ...snapshot(),
        overrides: nextOverrides,
        piiOverrides: nextPiiOverrides,
      })
      closeEditing()
      toast.success('Workspace override saved.')
    } catch (error) {
      const msg = toError(error).message
      logger.error('Failed to save data retention policy', { error: msg })
      toast.error(msg)
    }
  }

  async function removeCurrentOverride() {
    if (!editing || editing.draft.isOrgDefault) return
    const idSet = new Set(editing.original.workspaceIds)
    try {
      await persist({
        ...snapshot(),
        overrides: overrides.filter((o) => !idSet.has(o.workspaceId)),
        piiOverrides: piiOverrides.filter((p) => !idSet.has(p.workspaceId)),
      })
      closeEditing()
      toast.success('Workspace override removed.')
    } catch (error) {
      const msg = toError(error).message
      logger.error('Failed to remove workspace override', { error: msg })
      toast.error(msg)
    }
  }

  const listActions = [
    {
      id: 'add-override',
      text: 'Add override',
      icon: Plus,
      variant: 'primary' as const,
      onSelect: openAddOverride,
      disabled: freeWorkspaces.length === 0,
    },
  ]

  return (
    <>
      {editing ? (
        <PolicyDetail
          draft={editing.draft}
          original={editing.original}
          isNew={editing.isNew}
          changed={editingChanged}
          isSaving={updateMutation.isPending}
          canRemove={!editing.draft.isOrgDefault && !editing.isNew}
          workspaceOptions={workspacePickerOptions(editing.draft)}
          onChange={(draft) => {
            if (!updateMutation.isPending) setEditing({ ...editing, draft })
          }}
          onBack={() => guard.guardBack(closeEditing)}
          onDiscard={handleDiscard}
          onSave={savePolicy}
          onRemove={removeCurrentOverride}
        />
      ) : (
        <SettingsPanel actions={listActions}>
          <SettingsSection label='Retention policies'>
            <div className={RESOURCE_LIST_STACK}>
              <SettingsResourceRow
                title='Organization'
                description={orgRowSummary()}
                badge={<ChipTag variant='gray'>Default</ChipTag>}
                onClick={openEditOrg}
                clickLabel='Open organization retention policy'
                navigable
              />
              {overrideWorkspaceIds.map((workspaceId) => (
                <SettingsResourceRow
                  key={workspaceId}
                  title={workspaceName(workspaceId)}
                  description={overrideRowSummary(workspaceId)}
                  onClick={() => openEditOverride(workspaceId)}
                  clickLabel={`Open ${workspaceName(workspaceId)} retention override`}
                  navigable
                />
              ))}
            </div>
          </SettingsSection>
        </SettingsPanel>
      )}
    </>
  )
}

export function DataRetentionSettings({ organizationId: orgId }: DataRetentionSettingsProps) {
  const { data, isLoading } = useOrganizationRetention(orgId)
  const { data: workspaces = [] } = useWorkspacesQuery(Boolean(orgId))
  const { billingEnabled } = useDeploymentShape()

  if (isLoading) {
    return (
      <SettingsPanel
        actions={[
          {
            id: 'add-override',
            text: 'Add override',
            icon: Plus,
            variant: 'primary',
            disabled: true,
            onSelect: () => undefined,
          },
        ]}
      />
    )
  }

  if (!data) {
    return <SettingsEmptyState>Failed to load data retention settings.</SettingsEmptyState>
  }

  if (billingEnabled && !data.isEnterprise) {
    return <SettingsEmptyState>Data retention requires an Enterprise plan.</SettingsEmptyState>
  }

  return <DataRetentionForm key={orgId} initialData={data} orgId={orgId} workspaces={workspaces} />
}
