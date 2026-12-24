import { isEqual, sortBy } from 'es-toolkit'
import type { UpdateOrganizationDataRetentionBody } from '@/lib/api/contracts/organization'
import type { RetentionOverride } from '@/lib/api/contracts/primitives'
import {
  PII_STAGES,
  type PiiStages,
  sanitizeCustomPatterns,
  stripNerEntities,
} from '@/lib/guardrails/pii-entities'

export interface PiiOverride {
  id: string
  workspaceId: string
  stages: PiiStages
}

/** What the settings page edits. Retention periods are a day count or `'never'`. */
export interface RetentionState {
  logDays: string
  softDeleteDays: string
  taskCleanupDays: string
  /** `'never'` here means the review is off: unused uploads are never asked about. */
  unusedDocumentReviewDays: string
  /** `'never'` here means the policy is off: disconnected documents stay as standalone entries. */
  detachedSourceDays: string
  /** These are null where the organization does not have meeting notes. */
  transcriptDays: string | null
  deletedMeetingDays: string | null
  defaultPii: Omit<PiiOverride, 'workspaceId'> | null
  piiOverrides: PiiOverride[]
  overrides: RetentionOverride[]
}

/** Day bounds the retention contract accepts (1 day … 5 years). */
export const MIN_RETENTION_DAYS = 1
export const MAX_RETENTION_DAYS = 1825

/** Day count → hours. Throws rather than send a value the contract rejects. */
export function toRetentionHours(days: string): number {
  const parsed = Number(days)
  if (!Number.isFinite(parsed) || parsed < MIN_RETENTION_DAYS) {
    throw new Error(`Invalid retention period: ${JSON.stringify(days)}`)
  }
  return Math.min(MAX_RETENTION_DAYS, Math.round(parsed)) * 24
}

function daysToHours(days: string): number | null {
  if (days === 'never') return null
  return toRetentionHours(days)
}

/** Persist-time guarantee that `enabled` mirrors "has content" for every stage. */
function withSyncedEnabled(stages: PiiStages): PiiStages {
  return PII_STAGES.reduce((acc, key) => {
    // Block outputs are regex-only — strip any NER before persisting.
    const entityTypes =
      key === 'blockOutputs' ? stripNerEntities(stages[key].entityTypes) : stages[key].entityTypes
    // Drop half-typed rows (empty regex) so the boundary contract never rejects the save.
    const customPatterns = sanitizeCustomPatterns(stages[key].customPatterns)
    acc[key] = {
      ...stages[key],
      entityTypes,
      customPatterns,
      enabled: entityTypes.length > 0 || customPatterns.length > 0,
    }
    return acc
  }, {} as PiiStages)
}

function piiRules({ defaultPii, piiOverrides }: RetentionState) {
  const organizationRule = defaultPii ? [{ ...defaultPii, workspaceId: null }] : []
  return [...organizationRule, ...piiOverrides].map(({ id, workspaceId, stages }) => ({
    id,
    workspaceId,
    stages: withSyncedEnabled(stages),
  }))
}

/** Editing a workspace moves it to the end of its list, which changes nothing. */
function inOrder(value: RetentionState[keyof RetentionState]) {
  return Array.isArray(value) ? sortBy<{ workspaceId: string }>(value, ['workspaceId']) : value
}

/**
 * The settings that differ, and no others: anything sent replaces what another admin may have just
 * saved. The PII rules, and the workspace overrides, are each saved as one list.
 */
export function retentionChanges(
  current: RetentionState,
  next: RetentionState
): UpdateOrganizationDataRetentionBody {
  const differs = (...fields: (keyof RetentionState)[]) =>
    fields.some((field) => !isEqual(inOrder(current[field]), inOrder(next[field])))
  const changes: UpdateOrganizationDataRetentionBody = {}
  if (differs('logDays')) changes.logRetentionHours = daysToHours(next.logDays)
  if (differs('softDeleteDays')) changes.softDeleteRetentionHours = daysToHours(next.softDeleteDays)
  if (differs('taskCleanupDays')) changes.taskCleanupHours = daysToHours(next.taskCleanupDays)
  if (differs('unusedDocumentReviewDays'))
    changes.unusedDocumentReviewHours = daysToHours(next.unusedDocumentReviewDays)
  if (differs('detachedSourceDays'))
    changes.detachedConnectorDocumentRetentionHours = daysToHours(next.detachedSourceDays)
  if (differs('transcriptDays') && next.transcriptDays !== null)
    changes.meetingTranscriptRetentionHours = daysToHours(next.transcriptDays)
  if (differs('deletedMeetingDays') && next.deletedMeetingDays !== null)
    changes.deletedMeetingRetentionHours = daysToHours(next.deletedMeetingDays)
  if (differs('overrides')) changes.retentionOverrides = next.overrides
  if (differs('defaultPii', 'piiOverrides')) changes.piiRedaction = { rules: piiRules(next) }
  return changes
}
