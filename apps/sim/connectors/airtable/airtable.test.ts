import { createMockResponse } from '@sim/testing'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  beginListingCheckpoint,
  runResumableListing,
} from '@/lib/knowledge/connectors/listing-checkpoint'
import { airtableConnector } from '@/connectors/airtable/airtable'

const SOURCE = { baseId: 'appAAAAAAAAAAAAAA', tableIdOrName: 'tblAAAAAAAAAAAAAA' }

function json(body: unknown, status = 200) {
  return createMockResponse({ json: body, status })
}

function record(id: string) {
  return { id, createdTime: '2026-12-01T00:00:00.000Z', fields: { Name: `Row ${id}` } }
}

const fetchMock = vi.fn()

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

describe('Airtable connector expired list offset', () => {
  it('restarts the listing from the first page through the shared runner', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ records: [record('rec1')], offset: 'itr-stale' }))
      .mockResolvedValueOnce(json({ error: { type: 'LIST_RECORDS_ITERATOR_NOT_AVAILABLE' } }, 422))
      .mockResolvedValueOnce(json({ records: [record('rec1')], offset: 'itr-fresh' }))
      .mockResolvedValueOnce(json({ records: [record('rec2')] }))
    const processed: { generationId: string; ids: string[] }[] = []
    const completed = await runResumableListing({
      connectorConfig: airtableConnector,
      sourceConfig: SOURCE,
      syncContext: {},
      checkpoint: beginListingCheckpoint({
        fingerprint: '0'.repeat(64),
        generationId: 'original-generation',
        startedAt: new Date(),
      }),
      deadlineAt: Date.now() + 10000,
      beforePage: async () => {},
      getAccessToken: async () => 'token',
      processPage: async (documents, page) => {
        processed.push({
          generationId: page.generationId,
          ids: documents.map((doc) => doc.externalId),
        })
      },
      saveCheckpoint: async () => {},
    })

    expect(completed).toMatchObject({ complete: true, listedCount: 2, cursor: null })
    expect(completed.generationId).not.toBe('original-generation')
    expect(
      processed
        .filter((page) => page.generationId === completed.generationId)
        .flatMap((page) => page.ids)
    ).toEqual(['rec1', 'rec2'])
    expect(
      fetchMock.mock.calls.map(([input]) => new URL(String(input)).searchParams.get('offset'))
    ).toEqual([null, 'itr-stale', null, 'itr-fresh'])
  })

  it('does not treat another 422 as an expired offset', async () => {
    fetchMock.mockResolvedValue(json({ error: { type: 'INVALID_REQUEST_UNKNOWN' } }, 422))
    const error = await airtableConnector
      .listDocuments('token', SOURCE, 'offset:itr-1', {})
      .catch((value: unknown) => value)
    expect(error).toBeInstanceOf(Error)
    expect(airtableConnector.isListingCursorInvalidError?.(error)).toBe(false)
  })
})
