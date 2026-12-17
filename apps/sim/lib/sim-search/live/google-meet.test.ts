import { describe, expect, it } from 'vitest'
import { readGoogleMeet, searchGoogleMeet } from '@/lib/sim-search/live/google-meet'
import type { NativeClient } from '@/lib/sim-search/live/types'

const START = '2026-12-01T10:00:00Z'
const END = '2026-12-01T11:00:00Z'
const CONFERENCES = ['conferenceRecords/first', 'conferenceRecords/second']

function conference(name: string) {
  return { name, space: 'spaces/fixture', startTime: START, endTime: END }
}

function transcript(conferenceName: string) {
  return {
    name: `${conferenceName}/transcripts/t1`,
    state: 'FILE_GENERATED',
    startTime: START,
    endTime: END,
    docsDestination: { document: `doc-${conferenceName.split('/')[1]}` },
  }
}

function entry(conferenceName: string, text: unknown) {
  return {
    name: `${conferenceName}/transcripts/t1/entries/e1`,
    participant: `${conferenceName}/participants/p1`,
    text,
    startTime: START,
    endTime: END,
  }
}

/** Two ended conferences with one transcript each; `broken` names those whose entry is malformed. */
function meetClient(...broken: string[]): NativeClient {
  const responses = new Map<string, unknown>([
    ['/v2/conferenceRecords', { conferenceRecords: CONFERENCES.map(conference) }],
  ])
  for (const name of CONFERENCES) {
    responses.set(`/v2/${name}`, conference(name))
    responses.set(`/v2/${name}/transcripts`, { transcripts: [transcript(name)] })
    responses.set(`/v2/${name}/smartNotes`, {})
    responses.set(`/v2/${name}/transcripts/t1`, transcript(name))
    responses.set(`/v2/${name}/participants`, {
      participants: [
        { name: `${name}/participants/p1`, signedinUser: { displayName: 'Fixture Speaker' } },
      ],
    })
    responses.set(`/v2/${name}/transcripts/t1/entries`, {
      transcriptEntries: [entry(name, broken.includes(name) ? 42 : 'The roadmap is approved.')],
    })
  }
  const fail = async (): Promise<never> => {
    throw new Error('Unexpected request')
  }
  return {
    async json(path) {
      if (!responses.has(path)) throw new Error(`Unexpected path ${path}`)
      return responses.get(path)
    },
    text: fail,
    bytes: fail,
  }
}

describe('searchGoogleMeet', () => {
  it('skips a transcript that fails validation and returns the others as a partial page', async () => {
    const page = await searchGoogleMeet(meetClient(CONFERENCES[0]), {
      query: 'roadmap',
      limit: 5,
      scopes: [],
    })
    expect(page.documents.map((document) => document.id)).toEqual([
      `${CONFERENCES[1]}/transcripts/t1`,
    ])
    expect(page.partial).toBe(true)
    expect(page.message).toContain('failed validation')
  })

  it('reports the failed check when every transcript fails validation', async () => {
    await expect(
      searchGoogleMeet(meetClient(...CONFERENCES), { query: 'roadmap', limit: 5, scopes: [] })
    ).rejects.toThrow(/malformed, duplicated, or misattributed/)
  })
})

describe('readGoogleMeet', () => {
  it('still refuses a transcript that fails validation', async () => {
    await expect(
      readGoogleMeet(meetClient(CONFERENCES[0]), { id: `${CONFERENCES[0]}/transcripts/t1` })
    ).rejects.toThrow(/malformed, duplicated, or misattributed/)
  })
})
