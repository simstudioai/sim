import type {
  GleanImportAdoptionMember,
  GleanImportItem,
  GleanImportRun,
  GleanImportSettings,
  GleanOrganizationRun,
} from '@/lib/api/contracts/glean-import'
import {
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { adoptionStateOf, type GleanAdoptionMember } from '@/lib/glean/import/adoption'
import { GLEAN_IMPORT_NOTES } from '@/lib/glean/import/ledger'
import type { listItems } from '@/lib/glean/import/listing'
import type { OrganizationRunRow } from '@/lib/glean/import/organization'
import { type GleanImportRunRow, readCounts } from '@/lib/glean/import/progress'
import { effectiveSettings, type GleanImportSettingsRow } from '@/lib/glean/import/settings'

const policy = {
  auth: internalSessionAuth,
  errorPolicy: internalOrchestrationErrorPolicy,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
}

/** An import's page polls while it runs, so reads have a bucket apart from what people do. */
export const gleanImportReadRoutePolicy = {
  ...policy,
  rateLimit: internalRateLimits.user({
    bucketName: 'glean-import-read',
    config: { maxTokens: 120, refillRate: 2, refillIntervalMs: 1_000 },
  }),
}

export const gleanImportRoutePolicy = {
  ...policy,
  rateLimit: internalRateLimits.user({ bucketName: 'glean-import' }),
}

const iso = (date: Date | null) => date?.toISOString() ?? null

export function presentRun(run: GleanImportRunRow): GleanImportRun {
  return {
    id: run.id,
    trigger: run.trigger as GleanImportRun['trigger'],
    status: run.status,
    sections: Object.entries(readCounts(run.counts)).map(([section, counts]) => ({
      section: section as GleanImportRun['sections'][number]['section'],
      ...counts,
    })),
    error: run.error,
    createdAt: run.createdAt.toISOString(),
    startedAt: iso(run.startedAt),
    completedAt: iso(run.completedAt),
  }
}

type ItemRow = Awaited<ReturnType<typeof listItems>>['data'][number]

export function presentItem(row: ItemRow): GleanImportItem {
  return {
    id: row.id,
    kind: row.kind as GleanImportItem['kind'],
    section: row.section as GleanImportItem['section'],
    title: row.title,
    sourceUrl: row.sourceUrl,
    selected: row.selected,
    status: row.statusNow,
    gone: row.goneAt !== null,
    failed: row.failed,
    retryable: row.retryable,
    reason: row.reason as GleanImportItem['reason'],
    detail: row.detail,
    previewNotes: row.previewNotes,
    /** Beside them are the steps the person is done with, which only the report's lists go by. */
    notes: GLEAN_IMPORT_NOTES.filter((note) => row.notes.includes(note)),
    sourceCreatedAt: iso(row.sourceCreatedAt),
    sourceUpdatedAt: iso(row.sourceUpdatedAt),
    simObject:
      row.simObjectType && row.simObjectId
        ? { type: row.simObjectType, id: row.simObjectId }
        : null,
    conflictObjectId: row.conflictObjectId,
    version: row.version,
    importedAt: iso(row.importedAt),
  }
}

export function presentSettings({
  settings,
  ...surroundings
}: Pick<GleanImportSettings, 'registered' | 'personalWorkspacesEnabled'> & {
  settings: GleanImportSettingsRow | null
}): { settings: GleanImportSettings } {
  return {
    settings: {
      ...surroundings,
      ...effectiveSettings(settings),
    },
  }
}

export function presentAdoptionMember(row: GleanAdoptionMember): GleanImportAdoptionMember {
  return {
    userId: row.userId,
    name: row.name,
    email: row.email,
    state: adoptionStateOf(row),
    lastImportAt: iso(row.lastImportAt),
    importedCount: row.importedCount,
    failedCount: row.failedCount,
    keepImporting: row.keepImporting,
    lastRemindedAt: iso(row.lastRemindedAt),
  }
}

/** The engine writes only these for an organization's run. */
export const presentOrganizationError = (error: string | null) =>
  error as GleanOrganizationRun['error']

/** A run of the organization's import, with who started it. */
export function presentOrganizationRun({
  run,
  startedBy,
}: {
  run: OrganizationRunRow
  startedBy: { userId: string; name: string } | null
}): GleanOrganizationRun {
  const isListing = run.trigger === 'preview'
  const sections = isListing ? [] : Object.values(readCounts(run.counts))
  const sum = (numbers: number[]) => numbers.reduce((total, number) => total + number, 0)
  return {
    id: run.id,
    action: isListing ? 'listing' : 'import',
    status: run.status,
    error: presentOrganizationError(run.error),
    startedBy,
    total: sum(sections.map(({ selected }) => selected)),
    done: sum(
      sections.map(
        ({ imported, skipped, waiting, failed }) => imported + skipped + waiting + failed
      )
    ),
    createdAt: run.createdAt.toISOString(),
    completedAt: iso(run.completedAt),
  }
}
