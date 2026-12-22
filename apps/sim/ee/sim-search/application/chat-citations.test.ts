import { describe, expect, it } from 'vitest'
import { stripInteractiveCards } from '@/lib/mothership/chat/answer-text'
import {
  resolveSearchChatCitations,
  searchChatEvidence,
} from '@/ee/sim-search/application/chat-citations'

describe('stripInteractiveCards', () => {
  it('removes a JSON card, including closing markers inside its strings', () => {
    expect(
      stripInteractiveCards('Answer <options>{"1":{"title":"Say </options> x"}}</options> end')
    ).toBe('Answer  end')
  })
  it('keeps a closed card whose payload is not valid JSON, and the text after it', () => {
    const text = 'Before <options>{"a": oops}</options> after.'
    expect(stripInteractiveCards(text)).toBe(text)
  })
  it('drops a card left open before its JSON payload', () => {
    expect(stripInteractiveCards('Connect here <credential>{"type":"link"')).toBe('Connect here ')
  })
})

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
