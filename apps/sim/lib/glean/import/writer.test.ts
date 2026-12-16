/**
 * @vitest-environment node
 */
import type { SourceImportObjectRef } from '@sim/db/schema'
import { describe, expect, it } from 'vitest'
import { type GleanWriteResult, ledgerUpdateFor } from '@/lib/glean/import/writer'

const now = new Date('2026-12-15T12:00:00.000Z')
const fresh = { versionKey: 'v2', runId: 'run-1', now, status: 'found' } as const
const imported = { ...fresh, status: 'imported' } as const
const file: SourceImportObjectRef = {
  type: 'workspace_file',
  id: 'wf_1',
  revision: '3',
  contentHash: 'a1',
}
const copy: SourceImportObjectRef = {
  type: 'workspace_file',
  id: 'wf_2',
  revision: '1',
  contentHash: 'b2',
}

describe('ledgerUpdateFor', () => {
  it('records a write as the new baseline for telling a later edit', () => {
    expect(ledgerUpdateFor({ outcome: 'created', object: file }, fresh)).toEqual({
      status: 'imported',
      reason: null,
      detail: null,
      simObjectType: 'workspace_file',
      simObjectId: 'wf_1',
      simRevision: '3',
      contentHash: 'a1',
      notes: [],
      importedAt: now,
      handledVersionKey: 'v2',
      settledRunId: 'run-1',
      updatedAt: now,
    })
  })

  it.each<GleanWriteResult>([{ outcome: 'kept_sim_edit' }, { outcome: 'conflict_copy', copy }])(
    'never takes an edit made in Sim for its own write: $outcome',
    (result) => {
      const update = ledgerUpdateFor(result, imported)

      expect(update).not.toHaveProperty('simRevision')
      expect(update).not.toHaveProperty('simObjectId')
      expect(update).not.toHaveProperty('contentHash')
      expect(update).not.toHaveProperty('status')
      expect(update).toMatchObject({ reason: 'edited_in_sim', handledVersionKey: 'v2' })
    }
  )

  it('records what was added to an edited object, and still reports the change it held back', () => {
    const result: GleanWriteResult = {
      outcome: 'kept_sim_edit',
      object: file,
      notes: ['glean_links'],
    }

    expect(ledgerUpdateFor(result, imported)).toEqual({
      reason: 'edited_in_sim',
      detail: null,
      simRevision: '3',
      contentHash: 'a1',
      notes: ['glean_links'],
      importedAt: now,
      handledVersionKey: 'v2',
      settledRunId: 'run-1',
      updatedAt: now,
    })
  })

  it('keeps the copy beside an edited file apart from the file', () => {
    expect(ledgerUpdateFor({ outcome: 'conflict_copy', copy }, imported)).toMatchObject({
      conflictObjectId: 'wf_2',
      conflictRevision: '1',
      conflictContentHash: 'b2',
    })
  })

  it('drops a warning the latest write no longer earns, and keeps it when nothing was written', () => {
    expect(ledgerUpdateFor({ outcome: 'updated', object: file }, imported).notes).toEqual([])
    expect(ledgerUpdateFor({ outcome: 'unchanged' }, imported)).not.toHaveProperty('notes')
    expect(ledgerUpdateFor({ outcome: 'kept_sim_edit' }, imported)).not.toHaveProperty('notes')
  })

  it('reports what a conflict copy left out', () => {
    const result: GleanWriteResult = { outcome: 'conflict_copy', copy, notes: ['layout_lost'] }

    expect(ledgerUpdateFor(result, imported).notes).toEqual(['layout_lost'])
  })

  it('makes an item deleted in Sim final for the version it was found deleted at', () => {
    expect(ledgerUpdateFor({ outcome: 'deleted_in_sim' }, imported)).toMatchObject({
      status: 'deleted_in_sim',
      handledVersionKey: 'v2',
    })
  })

  it.each<GleanWriteResult>([
    { outcome: 'created', object: file },
    { outcome: 'failed', reason: 'rejected', detail: 'name' },
    { outcome: 'waiting', reason: 'rate_limited' },
  ])(
    'refuses to record $outcome for an item deleted in Sim, which would bring it back',
    (result) => {
      expect(() => ledgerUpdateFor(result, { ...fresh, status: 'deleted_in_sim' })).toThrow(
        'never written again'
      )
    }
  )

  it.each<GleanWriteResult>([
    { outcome: 'unchanged' },
    { outcome: 'kept_sim_edit' },
    { outcome: 'conflict_copy', copy },
    { outcome: 'updated', object: file },
  ])(
    'refuses $outcome for an item that has no Sim object, which would settle it unseen',
    (result) => {
      expect(() => ledgerUpdateFor(result, fresh)).toThrow('never imported')
    }
  )

  it('refuses a second Sim object for an imported item, which would orphan the first', () => {
    expect(() => ledgerUpdateFor({ outcome: 'created', object: file }, imported)).toThrow(
      'already has its Sim object'
    )
  })

  it.each<GleanWriteResult>([
    { outcome: 'waiting', reason: 'rate_limited' },
    { outcome: 'failed', reason: 'unexpected_shape', detail: 'title' },
    { outcome: 'skipped', reason: 'name_conflict' },
  ])('keeps an item that is in Sim imported when its update ends as $outcome', (result) => {
    expect(ledgerUpdateFor(result, imported).status).toBe('imported')
  })

  it('leaves a waiting item unsettled so the next run tries it again', () => {
    const update = ledgerUpdateFor({ outcome: 'waiting', reason: 'glean_unavailable' }, fresh)

    expect(update).not.toHaveProperty('handledVersionKey')
    expect(update).toMatchObject({ status: 'waiting', reason: 'glean_unavailable' })
  })

  it('settles a lasting failure so scheduled runs do not read it again until it changes', () => {
    const result: GleanWriteResult = { outcome: 'failed', reason: 'too_large', detail: '61 MB' }

    expect(ledgerUpdateFor(result, fresh)).toMatchObject({
      status: 'failed',
      reason: 'too_large',
      detail: '61 MB',
      handledVersionKey: 'v2',
    })
  })

  it('replaces the extra objects only when the writer reports them', () => {
    const extraObjects = [{ key: 'docs/usage.md', object: null, conflictCopy: null }]

    expect(ledgerUpdateFor({ outcome: 'unchanged' }, imported)).not.toHaveProperty('extraObjects')
    expect(ledgerUpdateFor({ outcome: 'unchanged', extraObjects }, imported)).toMatchObject({
      extraObjects,
    })
  })
})
