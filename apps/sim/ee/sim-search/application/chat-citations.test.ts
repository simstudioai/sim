import { describe, expect, it } from 'vitest'
import {
  resolveSearchChatCitations,
  searchChatEvidence,
} from '@/ee/sim-search/application/chat-citations'

describe('resolveSearchChatCitations', () => {
  it('gives each cited source the documentId read_document reads', () => {
    const documentId = 'live:v2.reference'
    const { citations } = resolveSearchChatCitations(
      'See <source>{"id":"live:0123456789abcdef0123456789abcdef"}</source>.',
      searchChatEvidence([
        {
          name: 'search_workspace',
          status: 'success',
          result: {
            success: true,
            data: {
              results: [
                {
                  citationId: 'live:0123456789abcdef0123456789abcdef',
                  citationUrl: 'https://docs.example.com/plan',
                  documentId,
                  documentName: 'Plan',
                },
              ],
            },
          },
        },
      ])
    )
    expect(citations).toEqual([
      expect.objectContaining({ title: 'Plan', url: 'https://docs.example.com/plan', documentId }),
    ])
  })
})
