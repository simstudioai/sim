import { FILE_DOC_LIMITS } from '@sim/realtime-protocol/file-doc'
import { idbKeyvalMock, idbKeyvalMockFns } from '@sim/testing/mocks/idb-keyval.mock'
import { get, update as updateValue } from 'idb-keyval'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'

vi.mock('idb-keyval', () => idbKeyvalMock)

import {
  type PendingDocumentRecovery,
  PendingFileDocUpdateJournal,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/collaboration/pending-update-journal'

function journal(): PendingFileDocUpdateJournal {
  return new PendingFileDocUpdateJournal({
    owner: { entityType: 'workspace' as const, entityId: 'workspace-1' },
    fileId: 'file-1',
    userId: 'user-1',
  })
}

function updateWith(text: string): Uint8Array {
  const doc = new Y.Doc()
  doc.getText('body').insert(0, text)
  return Y.encodeStateAsUpdate(doc)
}

describe('PendingFileDocUpdateJournal', () => {
  beforeEach(() => {
    idbKeyvalMockFns.store.clear()
    vi.mocked(updateValue)
      .mockReset()
      .mockImplementation(async (key, updater) => {
        idbKeyvalMockFns.store.set(String(key), updater(idbKeyvalMockFns.store.get(String(key))))
      })
  })

  it('reports when the current full recovery snapshot cannot be stored', async () => {
    const subject = journal()
    const pendingUpdate = updateWith('pending')

    const result = await subject.save(
      'doc-1',
      pendingUpdate,
      new Uint8Array(FILE_DOC_LIMITS.updateBytes * 2 + 1)
    )

    expect(result).toMatchObject({ status: 'limit-exceeded' })
  })

  it.each(['pendingUpdate', 'recoverySnapshot'] as const)(
    'isolates malformed %s bytes without replaying or deleting them',
    async (field) => {
      const subject = journal()
      const valid = updateWith('preserved snapshot')
      const invalid = new Uint8Array([255])
      const pending = field === 'pendingUpdate' ? invalid : valid
      const snapshot = field === 'recoverySnapshot' ? invalid : valid
      await subject.save('doc-1', pending, snapshot)

      await expect(subject.load('doc-1')).resolves.toBeNull()
      await expect(journal().load()).resolves.toBeNull()
      expect([...idbKeyvalMockFns.store.values()]).toEqual([
        expect.objectContaining({
          documents: [
            expect.objectContaining({
              docId: 'doc-1',
              pendingUpdate: pending,
              recoverySnapshot: snapshot,
              quarantined: true,
            }),
          ],
        }),
      ])

      const newUpdate = updateWith('new edits')
      await expect(subject.save('doc-1', newUpdate, newUpdate)).resolves.toMatchObject({
        status: 'saved',
        pendingUpdate: newUpdate,
      })
      await expect(subject.load('doc-1')).resolves.toMatchObject({ pendingUpdate: newUpdate })
      await subject.clear('doc-1', newUpdate)
      await expect(subject.load()).resolves.toBeNull()
      expect([...idbKeyvalMockFns.store.values()]).toEqual([
        expect.objectContaining({
          documents: [expect.objectContaining({ pendingUpdate: pending, quarantined: true })],
        }),
      ])
    }
  )

  it.each(['pendingUpdate', 'recoverySnapshot'] as const)(
    'saves new edits before loading a malformed existing %s without deleting the original',
    async (field) => {
      vi.useFakeTimers()
      const restored = new Y.Doc()
      try {
        const subject = journal()
        const valid = updateWith('recoverable original half')
        const invalid = new Uint8Array([255])
        await subject.save(
          'doc-1',
          field === 'pendingUpdate' ? invalid : valid,
          field === 'recoverySnapshot' ? invalid : valid
        )
        const original = (
          structuredClone([...idbKeyvalMockFns.store.values()][0]) as {
            documents: PendingDocumentRecovery[]
          }
        ).documents[0]
        await vi.advanceTimersByTimeAsync(1_000)
        const current = updateWith('current edits')

        await expect(subject.save('doc-1', current, current)).resolves.toEqual({
          status: 'saved',
          pendingUpdate: current,
        })
        await expect(journal().load('doc-1')).resolves.toMatchObject({ pendingUpdate: current })
        expect([...idbKeyvalMockFns.store.values()]).toEqual([
          expect.objectContaining({
            documents: [
              expect.objectContaining({ pendingUpdate: current }),
              { ...original, quarantined: true },
            ],
          }),
        ])

        const peer = journal()
        const later = updateWith('later peer edits')
        const combined = await peer.save('doc-1', later, later)
        expect(combined.status).toBe('saved')
        const recovery = await subject.load('doc-1')
        Y.applyUpdate(restored, recovery!.recoverySnapshot!)
        Y.applyUpdate(restored, recovery!.pendingUpdate)
        expect(restored.getText('body').toString()).toContain('current edits')
        expect(restored.getText('body').toString()).toContain('later peer edits')

        await peer.clear('doc-1', combined.pendingUpdate)
        await expect(subject.load('doc-1')).resolves.toBeNull()
        expect([...idbKeyvalMockFns.store.values()]).toEqual([
          expect.objectContaining({ documents: [{ ...original, quarantined: true }] }),
        ])
      } finally {
        restored.destroy()
        vi.useRealTimers()
      }
    }
  )

  it.each(['pendingUpdate', 'recoverySnapshot'] as const)(
    'preserves valid existing recovery when the incoming %s is malformed',
    async (field) => {
      const subject = journal()
      const existing = updateWith('existing valid history')
      await subject.save('doc-1', existing, existing)
      const before = structuredClone([...idbKeyvalMockFns.store.values()])
      const current = updateWith('current edits')
      const invalid = new Uint8Array([255])

      await expect(
        subject.save(
          'doc-1',
          field === 'pendingUpdate' ? invalid : current,
          field === 'recoverySnapshot' ? invalid : current
        )
      ).resolves.toMatchObject({ status: 'unavailable' })

      expect([...idbKeyvalMockFns.store.values()]).toEqual(before)
      await expect(subject.load('doc-1')).resolves.toMatchObject({ pendingUpdate: existing })
    }
  )

  it('does not quarantine a record that another tab replaced after the read', async () => {
    const subject = journal()
    const invalid = new Uint8Array([255])
    await subject.save('doc-1', invalid, invalid)
    const stale = structuredClone([...idbKeyvalMockFns.store.values()][0])
    idbKeyvalMockFns.store.clear()
    const valid = updateWith('concurrent valid edits')
    await subject.save('doc-1', valid, valid)
    vi.mocked(get).mockResolvedValueOnce(stale)

    await expect(subject.load()).resolves.toBeNull()
    await expect(subject.load()).resolves.toMatchObject({ pendingUpdate: valid })
  })

  it('prioritizes valid recovery within the existing record cap', async () => {
    const subject = journal()
    const valid = updateWith('valid')
    await subject.save('first', valid, valid)
    const invalid = new Uint8Array([255])
    await subject.save('invalid', invalid, invalid)
    await expect(subject.load('invalid')).resolves.toBeNull()
    await subject.save('second', valid, valid)
    await subject.save('third', valid, valid)

    for (const docId of ['first', 'second', 'third']) {
      await expect(subject.load(docId)).resolves.toMatchObject({ docId })
    }
    expect([...idbKeyvalMockFns.store.values()]).toEqual([
      expect.objectContaining({
        documents: expect.arrayContaining([
          expect.objectContaining({ docId: 'first' }),
          expect.objectContaining({ docId: 'second' }),
          expect.objectContaining({ docId: 'third' }),
        ]),
      }),
    ])
    expect(
      (idbKeyvalMockFns.store.values().next().value as { documents: unknown[] }).documents
    ).toHaveLength(3)
  })

  it('does not extend malformed recovery retention while quarantining it', async () => {
    vi.useFakeTimers()
    try {
      const subject = journal()
      const invalid = new Uint8Array([255])
      await subject.save('invalid', invalid, invalid)
      await vi.advanceTimersByTimeAsync(6 * 24 * 60 * 60 * 1_000)
      await expect(subject.load()).resolves.toBeNull()
      await vi.advanceTimersByTimeAsync(2 * 24 * 60 * 60 * 1_000)
      const valid = updateWith('new edits')
      await subject.save('current', valid, valid)

      expect([...idbKeyvalMockFns.store.values()]).toEqual([
        expect.objectContaining({ documents: [expect.objectContaining({ docId: 'current' })] }),
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('atomically preserves concurrent providers until their aggregate is acknowledged', async () => {
    const first = journal()
    const second = journal()
    const firstUpdate = updateWith('a')
    const secondUpdate = updateWith('b')

    await first.save('doc-1', firstUpdate, firstUpdate)
    const combined = await second.save('doc-1', secondUpdate, secondUpdate)
    await first.clear('doc-1', firstUpdate)
    await expect(first.load('doc-1')).resolves.not.toBeNull()

    const recovered = new Y.Doc()
    Y.applyUpdate(recovered, combined.pendingUpdate)
    expect(recovered.getText('body').toString()).toHaveLength(2)

    await second.clear('doc-1', combined.pendingUpdate)
    await expect(first.load('doc-1')).resolves.toBeNull()
  })

  it('preserves the snapshot dependencies of pending edits from concurrent tabs', async () => {
    const first = journal()
    const second = journal()
    const base = new Y.Doc()
    base.getText('body').insert(0, 'base')
    const firstDoc = new Y.Doc()
    const secondDoc = new Y.Doc()
    Y.applyUpdate(firstDoc, Y.encodeStateAsUpdate(base))
    Y.applyUpdate(secondDoc, Y.encodeStateAsUpdate(base))

    firstDoc.getText('body').insert(4, ' acknowledged')
    const firstVector = Y.encodeStateVector(firstDoc)
    firstDoc.getText('body').insert(17, ' pending-first')
    await first.save(
      'doc-1',
      Y.encodeStateAsUpdate(firstDoc, firstVector),
      Y.encodeStateAsUpdate(firstDoc)
    )

    const secondVector = Y.encodeStateVector(secondDoc)
    secondDoc.getText('body').insert(4, ' pending-second')
    await second.save(
      'doc-1',
      Y.encodeStateAsUpdate(secondDoc, secondVector),
      Y.encodeStateAsUpdate(secondDoc)
    )

    const stored = await journal().load('doc-1')
    expect(stored).not.toBeNull()
    const recovered = new Y.Doc()
    Y.applyUpdate(recovered, stored!.recoverySnapshot!)
    Y.applyUpdate(recovered, stored!.pendingUpdate)

    const expected = new Y.Doc()
    Y.applyUpdate(expected, Y.encodeStateAsUpdate(firstDoc))
    Y.applyUpdate(expected, Y.encodeStateAsUpdate(secondDoc))
    expect(recovered.getText('body').toString()).toBe(expected.getText('body').toString())
    expect(recovered.getText('body').toString()).toContain('pending-first')
    expect(recovered.getText('body').toString()).toContain('pending-second')
    for (const doc of [base, firstDoc, secondDoc, recovered, expected]) doc.destroy()
  })

  it('bounds the combined snapshots without overwriting the previous recovery copy', async () => {
    const subject = journal()
    const pendingUpdate = updateWith('pending')
    const firstSnapshot = updateWith('a'.repeat(FILE_DOC_LIMITS.updateBytes))
    const secondSnapshot = updateWith('b'.repeat(FILE_DOC_LIMITS.updateBytes))
    await subject.save('doc-1', pendingUpdate, firstSnapshot)

    await expect(subject.save('doc-1', pendingUpdate, secondSnapshot)).resolves.toMatchObject({
      status: 'limit-exceeded',
    })
    const recovered = await subject.load('doc-1')
    expect(recovered?.recoverySnapshot).toBeInstanceOf(Uint8Array)
    expect(Buffer.from(recovered!.recoverySnapshot!).equals(Buffer.from(firstSnapshot))).toBe(true)
  })

  it('clears only the acknowledged document identity', async () => {
    const subject = journal()
    const oldUpdate = updateWith('old')
    const currentUpdate = updateWith('current')
    await subject.save('old-doc', oldUpdate, oldUpdate)
    await subject.save('current-doc', currentUpdate, currentUpdate)

    await subject.clear('old-doc', oldUpdate)

    await expect(subject.load('old-doc')).resolves.toBeNull()
    await expect(subject.load('current-doc')).resolves.toMatchObject({ docId: 'current-doc' })
  })

  it('isolates records by user, workspace, and file', async () => {
    const first = journal()
    const otherUser = new PendingFileDocUpdateJournal({
      owner: { entityType: 'workspace' as const, entityId: 'workspace-1' },
      fileId: 'file-1',
      userId: 'user-2',
    })
    const update = updateWith('draft')

    await first.save('doc-1', update, update)

    await expect(first.load()).resolves.not.toBeNull()
    await expect(otherUser.load()).resolves.toBeNull()
  })
})
