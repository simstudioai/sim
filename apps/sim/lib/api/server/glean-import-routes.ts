import type {
  GleanImportAdoptionMember,
  GleanImportItem,
  GleanImportRun,
  GleanImportSettings,
} from '@/lib/api/contracts/glean-import'
import {
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { adoptionStateOf, type GleanAdoptionMember } from '@/lib/glean/import/adoption'
import { GLEAN_IMPORT_MIN_INTERVAL_MINUTES } from '@/lib/glean/import/ledger'
import type { listItems } from '@/lib/glean/import/listing'
import { type GleanImportRunRow, readCounts } from '@/lib/glean/import/progress'
import type { GleanImportSettingsRow } from '@/lib/glean/import/settings'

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
    status: row.status,
    gone: row.goneAt !== null,
    failed: row.failed,
    reason: row.reason as GleanImportItem['reason'],
    detail: row.detail,
    previewNotes: row.previewNotes,
    notes: row.notes as GleanImportItem['notes'],
    sourceCreatedAt: iso(row.sourceCreatedAt),
    sourceUpdatedAt: iso(row.sourceUpdatedAt),
    simObject:
      row.simObjectType && row.simObjectId
        ? { type: row.simObjectType, id: row.simObjectId }
        : null,
    conflictObjectId: row.conflictObjectId,
    importedAt: iso(row.importedAt),
  }
}

export function presentSettings({
  registered,
  settings,
}: {
  registered: boolean
  settings: GleanImportSettingsRow | null
}): { settings: GleanImportSettings } {
  return {
    settings: {
      registered,
      enabled: settings?.enabled ?? false,
      syncIntervalMinutes: settings?.syncIntervalMinutes ?? GLEAN_IMPORT_MIN_INTERVAL_MINUTES,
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
