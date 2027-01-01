'use client'

import { type ReactNode, useState } from 'react'
import {
  ActivityRow,
  Badge,
  CheckboxRow,
  Chip,
  ChipConfirmModal,
  ChipDropdown,
  ChipTabs,
  OverflowText,
  SearchField,
  Switch,
  toast,
} from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { generateId } from '@sim/utils/id'
import { useQueryState } from 'nuqs'
import { CustomPatternsEditor } from '@/components/pii/custom-patterns-editor'
import { QueryLoadError } from '@/components/resource-states'
import { saveDiscardActions } from '@/components/settings/save-discard-actions'
import { SettingsList } from '@/components/settings/settings-list'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { useSettingsSubview } from '@/components/settings/use-settings-subview'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import { toastError } from '@/lib/api/client/error-toast'
import { readableData } from '@/lib/api/client/errors'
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
import {
  retentionPolicyCreateParam,
  retentionPolicyIdParam,
  retentionStageParam,
} from '@/app/o/[organizationId]/settings/components/search-params'
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { SettingsUpgradeNotice } from '@/app/workspace/[workspaceId]/settings/components/settings-upgrade-notice'
import {
  MAX_RETENTION_DAYS,
  MIN_RETENTION_DAYS,
  type PiiOverride,
  retentionChanges,
  type RetentionState,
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

/** The `policy` URL value that opens the organization defaults; any other value is a workspace id. */
const ORGANIZATION_POLICY_ID = 'organization'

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
  /** The open sub-view the draft belongs to: the policy id, or `new` for an override being added. */
  key: string
  draft: PolicyDraft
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
function retentionLabel(hours: number | null | undefined): string {
  if (hours === undefined) return 'inherited'
  if (hours === null) return 'forever'
  return `${Math.round(hours / 24)}d`
}

/** Row-summary label for a retention field driven by a `RetentionSelect` day value. */
function dayValueLabel(days: string): string {
  if (days === 'never') return 'forever'
  if (!days) return '—'
  return `${days}d`
}

function isShorterRetention(days: string, savedDays: string | null): boolean {
  if (days === 'never' || savedDays === null) return false
  return savedDays === 'never' || Number(days) < Number(savedDays)
}

interface RetentionSelectProps {
  /** The row's label, announced for the dropdown. */
  'aria-label': string
  value: string
  onChange: (value: string) => void
  /** Prepend an "Inherit from organization" option (workspace-override fields). */
  allowInherit?: boolean
  /** Label of the `'never'` option, for a policy where no period means it is off. */
  neverLabel?: string
}

function RetentionSelect({
  'aria-label': ariaLabel,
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

  return (
    <div className='w-45'>
      <ChipDropdown
        aria-label={ariaLabel}
        value={value}
        onChange={onChange}
        options={options}
        align='start'
        fullWidth
        matchTriggerWidth={false}
      />
    </div>
  )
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
      <SearchField placeholder='Search PII types…' value={search} onChange={setSearch} />
      {belowSearch}
      <div className='flex flex-col gap-3'>
        {groups.map((group) => (
          <div key={group.label} className='flex flex-col gap-1.5'>
            <span className='text-caption text-[var(--text-muted)]'>{group.label}</span>
            <div className='-mx-2 grid grid-cols-2 gap-x-2 gap-y-0.5'>
              {group.entities.map((entity) => {
                const checkboxId = `pii-${entity.value}`
                return (
                  <CheckboxRow
                    key={entity.value}
                    id={checkboxId}
                    checked={selected.includes(entity.value)}
                    onCheckedChange={() => toggle(entity.value)}
                  >
                    <OverflowText label={entity.label} className='text-sm' />
                  </CheckboxRow>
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
    <div className='w-45'>
      <ChipDropdown
        aria-label='Language'
        value={value}
        onChange={onChange}
        options={PII_LANGUAGES.map((l) => ({ value: l.value, label: l.label }))}
        align='start'
        fullWidth
        matchTriggerWidth={false}
      />
    </div>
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
    <div className='flex flex-col gap-6'>
      <span className='text-caption text-[var(--text-muted)]'>{description}</span>

      <div className='flex flex-col gap-2'>
        <div className='flex flex-col gap-1'>
          <span className='text-sm text-[var(--text-primary)]'>Entity types</span>
          <span className='text-caption text-[var(--text-muted)]'>
            US Social Security Number, US bank account number and Date or time often redact more
            than intended
          </span>
        </div>
        <EntityCheckboxGrid
          groups={groups}
          selected={value.entityTypes}
          onChange={(entityTypes) => update({ entityTypes })}
          belowSearch={
            <SettingsRow label='Language'>
              <PiiLanguageSelect
                value={value.language}
                onChange={(language) =>
                  update({
                    language,
                    entityTypes: pruneEntitiesForLanguage(value.entityTypes, language),
                  })
                }
              />
            </SettingsRow>
          }
        />
      </div>

      <div className='flex flex-col gap-2'>
        <div className='flex flex-col gap-1'>
          <span className='text-sm text-[var(--text-primary)]'>Custom patterns</span>
          <span className='text-caption text-[var(--text-muted)]'>
            Each match becomes its replacement in angle brackets, like &lt;EMPLOYEE_ID&gt;
          </span>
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
  onRemove: () => Promise<void>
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
  const [defaultStage] = useState<PiiStageKey>(
    () =>
      PII_STAGE_META.find((s) => stageHasContent(draft.piiStages[s.key]))?.key ??
      PII_STAGE_META[0].key
  )
  const [stageParam, setStageParam] = useQueryState(
    retentionStageParam.key,
    retentionStageParam.parser
  )
  const activeStage = stageParam ?? defaultStage
  const [showRemoveConfirm, setShowRemoveConfirm] = useState(false)
  const activeStageMeta = PII_STAGE_META.find((s) => s.key === activeStage) ?? PII_STAGE_META[0]
  const title = isOrg
    ? 'Organization defaults'
    : isNew
      ? 'Add workspace override'
      : 'Edit workspace override'

  return (
    <>
      <SettingsPanel
        back={{ onSelect: onBack }}
        title={title}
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
                deleteAction(() => setShowRemoveConfirm(true), {
                  label: 'Remove',
                  disabled: isSaving,
                }),
              ]
            : []),
        ]}
      >
        <fieldset disabled={isSaving} className='contents'>
          {!isOrg && (
            <SettingsSection label='Workspaces'>
              <SettingsRow label='Applies to'>
                <div className='w-45'>
                  <ChipDropdown
                    aria-label='Applies to'
                    multiple
                    showAllOption={false}
                    allLabel='Select workspaces'
                    align='start'
                    fullWidth
                    matchTriggerWidth={false}
                    value={draft.workspaceIds}
                    onChange={(workspaceIds) => onChange({ ...draft, workspaceIds })}
                    options={workspaceOptions}
                  />
                </div>
              </SettingsRow>
            </SettingsSection>
          )}

          <SettingsSection label='Retention'>
            <SettingsRow
              label='Log retention'
              description='Delete execution and job logs after this period'
            >
              <RetentionSelect
                aria-label='Log retention'
                allowInherit={!isOrg}
                value={draft.logDays}
                onChange={(logDays) => onChange({ ...draft, logDays })}
              />
            </SettingsRow>
            <SettingsRow
              label='Soft deletion cleanup'
              description='Permanently remove deleted resources after this period'
            >
              <RetentionSelect
                aria-label='Soft deletion cleanup'
                allowInherit={!isOrg}
                value={draft.softDeleteDays}
                onChange={(softDeleteDays) => onChange({ ...draft, softDeleteDays })}
              />
            </SettingsRow>
            <SettingsRow
              label='Task cleanup'
              description='Delete Chat conversations and inbox tasks after this period'
            >
              <RetentionSelect
                aria-label='Task cleanup'
                allowInherit={!isOrg}
                value={draft.taskCleanupDays}
                onChange={(taskCleanupDays) => onChange({ ...draft, taskCleanupDays })}
              />
            </SettingsRow>
            <SettingsRow
              label='Unused document review'
              description={
                draft.unusedDocumentReviewDays !== 'never' &&
                draft.unusedDocumentReviewDays !== INHERIT
                  ? 'Unused uploads are sent for review weekly, then archived after 30 days without a response'
                  : 'Ask uploaders to review unused documents'
              }
            >
              <RetentionSelect
                aria-label='Unused document review'
                allowInherit={!isOrg}
                neverLabel='Off'
                value={draft.unusedDocumentReviewDays}
                onChange={(unusedDocumentReviewDays) =>
                  onChange({ ...draft, unusedDocumentReviewDays })
                }
              />
            </SettingsRow>
            <SettingsRow
              label='Disconnected documents'
              description={
                draft.detachedSourceDays !== 'never' && draft.detachedSourceDays !== INHERIT
                  ? 'Kept documents are hidden, then deleted unless restored'
                  : 'Delete the kept documents of a removed source'
              }
            >
              <RetentionSelect
                aria-label='Disconnected documents'
                allowInherit={!isOrg}
                neverLabel='Off'
                value={draft.detachedSourceDays}
                onChange={(detachedSourceDays) => onChange({ ...draft, detachedSourceDays })}
              />
            </SettingsRow>
            {draft.transcriptDays !== null && (
              <SettingsRow
                label='Meeting transcripts'
                description={
                  isShorterRetention(draft.transcriptDays, original.transcriptDays) ? (
                    <span className='text-[var(--text-error)]'>
                      Transcripts of older meetings are permanently deleted
                    </span>
                  ) : undefined
                }
              >
                <RetentionSelect
                  aria-label='Meeting transcripts'
                  value={draft.transcriptDays}
                  onChange={(transcriptDays) => onChange({ ...draft, transcriptDays })}
                />
              </SettingsRow>
            )}
            {draft.deletedMeetingDays !== null && (
              <SettingsRow
                label='Deleted meetings'
                description={
                  isShorterRetention(draft.deletedMeetingDays, original.deletedMeetingDays) ? (
                    <span className='text-[var(--text-error)]'>
                      Older deleted meetings are permanently deleted
                    </span>
                  ) : undefined
                }
              >
                <RetentionSelect
                  aria-label='Deleted meetings'
                  value={draft.deletedMeetingDays}
                  onChange={(deletedMeetingDays) => onChange({ ...draft, deletedMeetingDays })}
                />
              </SettingsRow>
            )}
          </SettingsSection>

          <SettingsSection
            label='PII redaction'
            actions={
              showPiiGrid ? (
                <Chip
                  edge='end'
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
                  disabledReason='Nothing selected'
                >
                  Deselect all
                </Chip>
              ) : undefined
            }
          >
            {!isOrg && (
              <SettingsRow label='Override redaction' htmlFor='pii-redaction-override'>
                <Switch
                  id='pii-redaction-override'
                  checked={draft.piiOverride}
                  onCheckedChange={(piiOverride) => onChange({ ...draft, piiOverride })}
                />
              </SettingsRow>
            )}
            {showPiiGrid && (
              <div className='flex flex-col gap-3'>
                <ChipTabs
                  value={activeStage}
                  onChange={(stage) => void setStageParam(stage)}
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
              </div>
            )}
          </SettingsSection>
        </fieldset>
      </SettingsPanel>

      <ChipConfirmModal
        open={showRemoveConfirm}
        onOpenChange={setShowRemoveConfirm}
        title='Remove override'
        text={[
          'The organization defaults apply to ',
          {
            text:
              draft.workspaceIds.length === 1
                ? 'this workspace'
                : `these ${draft.workspaceIds.length} workspaces`,
            bold: true,
          },
          ' instead',
        ]}
        confirm={{
          label: 'Remove',
          onClick: onRemove,
          pendingLabel: 'Removing…',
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
  /** Undefined when the workspace list failed to load. */
  workspaces: WorkspaceSummary[] | undefined
}

function DataRetentionForm({ initialData: data, orgId, workspaces }: DataRetentionFormProps) {
  const updateMutation = useUpdateOrganizationRetention()
  const workspaceOptions = (workspaces ?? [])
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
  const policyView = useSettingsSubview({
    idParam: retentionPolicyIdParam.key,
    createParam: retentionPolicyCreateParam.key,
  })
  const [draftEdit, setDraftEdit] = useState<EditingPolicy | null>(null)
  /** The stage tab is scoped to one policy, so opening or closing a policy resets it. */
  const [, setRetentionStage] = useQueryState(retentionStageParam.key, retentionStageParam.parser)

  const overrideWorkspaceIds = Array.from(
    new Set([...overrides.map((o) => o.workspaceId), ...piiOverrides.map((p) => p.workspaceId)])
  ).sort((a, b) => workspaceName(a).localeCompare(workspaceName(b)))
  const takenWorkspaceIds = new Set(overrideWorkspaceIds)
  const freeWorkspaces = workspaceOptions.filter((w) => !takenWorkspaceIds.has(w.value))

  /** The policy the URL opens, read from the saved state; a stale id shows the list. */
  const openPolicy: { key: string; original: PolicyDraft; isNew: boolean } | null =
    policyView.creating
      ? freeWorkspaces.length > 0
        ? { key: 'new', original: newOverrideDraft(), isNew: true }
        : null
      : policyView.id === ORGANIZATION_POLICY_ID
        ? { key: policyView.id, original: orgDraft(), isNew: false }
        : policyView.id !== null && takenWorkspaceIds.has(policyView.id)
          ? { key: policyView.id, original: overrideDraft(policyView.id), isNew: false }
          : null
  const editing = openPolicy
    ? {
        ...openPolicy,
        draft: draftEdit?.key === openPolicy.key ? draftEdit.draft : openPolicy.original,
      }
    : null

  const editingChanged =
    editing !== null &&
    normalizePolicyDraft(editing.draft) !== normalizePolicyDraft(editing.original)
  const guard = useSettingsUnsavedGuard({
    isDirty: editingChanged,
    navigationBlocked: updateMutation.isPending,
    onDiscard: handleDiscard,
  })

  /** Options for the detail workspace picker — excludes workspaces taken by OTHER overrides. */
  function workspacePickerOptions(draft: PolicyDraft): { value: string; label: string }[] {
    const others = new Set(overrideWorkspaceIds.filter((id) => !draft.workspaceIds.includes(id)))
    return workspaceOptions.filter((w) => !others.has(w.value))
  }

  /** The three windows and PII, short enough to read whole; the detail view shows the rest. */
  function orgRowSummary(): string {
    return [
      `Logs ${dayValueLabel(logDays)}`,
      `Deleted items ${dayValueLabel(softDeleteDays)}`,
      `Tasks ${dayValueLabel(taskCleanupDays)}`,
      defaultPii && anyStageHasContent(defaultPii.stages)
        ? `PII: ${stageSummary(defaultPii.stages)}`
        : 'No PII',
    ].join(' · ')
  }

  function overrideRowSummary(workspaceId: string): string {
    const ov = overrides.find((o) => o.workspaceId === workspaceId)
    const pii = piiOverrides.find((p) => p.workspaceId === workspaceId)
    return [
      `Logs ${retentionLabel(ov?.logRetentionHours)}`,
      `Deleted items ${retentionLabel(ov?.softDeleteRetentionHours)}`,
      `Tasks ${retentionLabel(ov?.taskCleanupHours)}`,
      pii ? `PII: ${stageSummary(pii.stages)}` : 'PII inherited',
    ].join(' · ')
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

  function orgDraft(): PolicyDraft {
    return {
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
  }

  function newOverrideDraft(): PolicyDraft {
    return {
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
  }

  function overrideDraft(workspaceId: string): PolicyDraft {
    const ov = overrides.find((o) => o.workspaceId === workspaceId)
    const pii = piiOverrides.find((p) => p.workspaceId === workspaceId)
    return {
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
  }

  function resetEditor() {
    setDraftEdit(null)
    void setRetentionStage(null)
  }

  function closeEditing() {
    resetEditor()
    policyView.close()
  }

  function handleDiscard() {
    setDraftEdit(null)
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
        toast.success('Organization defaults saved')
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
      toast.success('Workspace override saved')
    } catch (error) {
      logger.error('Failed to save data retention policy', { error })
      toastError("Couldn't save retention policy", error)
    }
  }

  async function removeCurrentOverride() {
    if (!editing || editing.draft.isOrgDefault) return
    const idSet = new Set(editing.original.workspaceIds)
    await persist({
      ...snapshot(),
      overrides: overrides.filter((o) => !idSet.has(o.workspaceId)),
      piiOverrides: piiOverrides.filter((p) => !idSet.has(p.workspaceId)),
    })
    closeEditing()
    toast.success('Workspace override removed')
  }

  const listActions = [
    {
      id: 'add-override',
      label: 'Add override',
      icon: Plus,
      variant: 'primary' as const,
      onSelect: () => {
        resetEditor()
        policyView.create()
      },
      disabled: freeWorkspaces.length === 0,
      disabledReason:
        freeWorkspaces.length > 0
          ? undefined
          : workspaces
            ? 'Every workspace already has an override'
            : "Workspaces haven't loaded",
    },
  ]

  return editing ? (
    <PolicyDetail
      key={editing.key}
      draft={editing.draft}
      original={editing.original}
      isNew={editing.isNew}
      changed={editingChanged}
      isSaving={updateMutation.isPending}
      canRemove={!editing.draft.isOrgDefault && !editing.isNew}
      workspaceOptions={workspacePickerOptions(editing.draft)}
      onChange={(draft) => {
        if (!updateMutation.isPending) setDraftEdit({ key: editing.key, draft })
      }}
      onBack={() => guard.guardBack(closeEditing)}
      onDiscard={handleDiscard}
      onSave={savePolicy}
      onRemove={removeCurrentOverride}
    />
  ) : (
    <SettingsPanel actions={listActions}>
      <SettingsList>
        <ActivityRow
          title='Organization'
          detail={orgRowSummary()}
          textMetadata={<Badge>Default</Badge>}
          onOpen={() => {
            resetEditor()
            policyView.open(ORGANIZATION_POLICY_ID)
          }}
        />
        {overrideWorkspaceIds.map((workspaceId) => (
          <ActivityRow
            key={workspaceId}
            title={workspaceName(workspaceId)}
            detail={overrideRowSummary(workspaceId)}
            onOpen={() => {
              resetEditor()
              policyView.open(workspaceId)
            }}
          />
        ))}
      </SettingsList>
    </SettingsPanel>
  )
}

export function DataRetentionSettings({ organizationId: orgId }: DataRetentionSettingsProps) {
  const retention = useOrganizationRetention(orgId)
  const { error, isLoading } = retention
  const data = readableData(retention)
  const workspaces = useWorkspacesQuery(Boolean(orgId))
  const { billingEnabled } = useDeploymentShape()

  if (isLoading || workspaces.isLoading) return <SettingsPanel />

  const errorState = (
    <>
      {error && (
        <QueryLoadError query={retention} fallback="Couldn't load data retention settings" />
      )}
      {workspaces.error && (
        <QueryLoadError query={workspaces} fallback="Couldn't load workspaces" />
      )}
    </>
  )

  if (!data) {
    return <SettingsPanel>{errorState}</SettingsPanel>
  }

  if (billingEnabled && !data.isEnterprise) {
    return (
      <SettingsPanel>
        {errorState}
        <SettingsSection label='Plan'>
          <SettingsUpgradeNotice title='Data retention requires an Enterprise plan' />
        </SettingsSection>
      </SettingsPanel>
    )
  }

  return (
    <>
      {errorState}
      <DataRetentionForm
        key={orgId}
        initialData={data}
        orgId={orgId}
        workspaces={readableData(workspaces)}
      />
    </>
  )
}
