import { describe, expect, it } from 'vitest'
import { stripInteractiveCards } from '@/lib/mothership/chat/answer-text'
import type { StreamEvent } from '@/lib/mothership/request/types'
import {
  createSearchChatAnswerStream,
  type SearchChatAnswerUpdate,
} from '@/ee/sim-search/application/chat-answer-stream'
import {
  resolveSearchChatCitations,
  searchChatEvidence,
} from '@/ee/sim-search/application/chat-citations'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

const output = {
  success: true,
  data: {
    results: [
      {
        citationId: 'document:one',
        citationUrl: 'https://docs.example/one',
        documentName: 'Launch checklist',
      },
    ],
  },
}
const CITED = '<source>{"id":"document:one"}</source>'

const text = (content: string, extra: object = {}) =>
  ({ type: 'text', payload: { channel: 'assistant', text: content }, ...extra }) as StreamEvent
const thinking = (content: string) =>
  ({ type: 'text', payload: { channel: 'thinking', text: content } }) as StreamEvent
const toolCall = {
  type: 'tool',
  payload: { phase: 'call', toolCallId: 'search', toolName: 'search_workspace' },
} as StreamEvent
const toolResult = {
  type: 'tool',
  payload: {
    phase: 'result',
    toolCallId: 'search',
    toolName: 'search_workspace',
    success: true,
    output,
  },
} as StreamEvent

function stream(registry = new ResolvedSecretTraceRegistry()) {
  const updates: SearchChatAnswerUpdate[] = []
  const answer = createSearchChatAnswerStream(registry, (update) => updates.push(update))
  /** What a client that follows the events holds. */
  const read = () =>
    updates.reduce((held, update) => (update.type === 'reset' ? '' : held + update.content), '')
  return { ...answer, updates, read }
}

describe('the Assistant answer as it is written', () => {
  it.each([
    ['prose with < and <b>markup</b>', 'a < b, then <b>bold</b> <sources> and <'],
    ['a citation', `See ${CITED}, and ${CITED}.`],
    ['an unknown source', 'See <source>{"id":"document:two"}</source>.'],
    ['hidden reasoning', 'One. <thinking>not for <b>callers</b></thinking>Two.'],
    ['a tag inside reasoning', 'One. <thinking>cite with a <source> tag</thinking>Two.'],
    ['a card', 'Done. <options>[{"title":"</options> inside"}]</options> After.'],
    ['a card left open', 'Done. <options>{"title":"Next'],
    ['a tag that is only prose', 'The <question>tag</question> stays, <question> too.'],
  ])('never shows a caller text the finished answer lacks: %s', (_name, raw) => {
    const { content } = resolveSearchChatCitations(
      stripInteractiveCards(raw),
      searchChatEvidence([{ name: 'search_workspace', status: 'success', result: output }])
    )
    const answer = stream()
    answer.onEvent(toolResult)
    for (const character of raw) {
      answer.onEvent(text(character))
      expect(content.startsWith(answer.read()), answer.read()).toBe(true)
    }
    answer.finish(content)
    expect(answer.read()).toBe(content)
    expect(answer.updates).not.toContainEqual({ type: 'reset' })
  })

  it('never shows more than the finished answer, however its tags are nested', () => {
    const parts = [
      'text ',
      '<thinking>',
      '</thinking>',
      '<source>',
      '</source>',
      '{"id":"document:one"}',
      '<options>',
      '</options>',
      '["</options>"]',
    ]
    const evidence = searchChatEvidence([
      { name: 'search_workspace', status: 'success', result: output },
    ])
    let streamed = 0
    for (let index = 0; index < parts.length ** 5; index++) {
      const written = Array.from(
        { length: 5 },
        (_, place) => parts[Math.floor(index / parts.length ** place) % parts.length]
      )
      const { content } = resolveSearchChatCitations(
        stripInteractiveCards(written.join('')),
        evidence
      )
      const answer = stream()
      answer.onEvent(toolResult)
      for (const part of written) {
        answer.onEvent(text(part))
        if (!content.startsWith(answer.read()))
          throw new Error(`${written.join('')} showed ${answer.read()} of ${content}`)
      }
      if (answer.read()) streamed++
    }
    expect(streamed).toBeGreaterThan(0)
  }, 60_000)

  it('shows prose before the answer is finished', () => {
    const answer = stream()
    answer.onEvent(text('Dana owns '))
    answer.onEvent(text('the checklist'))
    expect(answer.updates).toEqual([
      { type: 'chunk', content: 'Dana owns ' },
      { type: 'chunk', content: 'the checklist' },
    ])
  })

  it('takes back text written before a tool call, and only then', () => {
    const answer = stream()
    answer.onEvent(toolCall)
    expect(answer.updates).toEqual([])
    answer.onEvent(text('Let me look.'))
    answer.onEvent(toolCall)
    answer.onEvent(toolResult)
    answer.onEvent(text('Dana.'))
    expect(answer.updates).toEqual([
      { type: 'chunk', content: 'Let me look.' },
      { type: 'reset' },
      { type: 'chunk', content: 'Dana.' },
    ])
  })

  it('leaves out reasoning and what a subagent writes', () => {
    const answer = stream()
    answer.onEvent(thinking('hm'))
    const lane = { scope: { lane: 'subagent', parentToolCallId: 'helper' } }
    answer.onEvent(text('aside', lane))
    answer.onEvent(text('Dana.'))
    answer.onEvent({ ...toolCall, ...lane } as StreamEvent)
    expect(answer.updates).toEqual([{ type: 'chunk', content: 'Dana.' }])
  })

  it('starts over when the finished answer differs from what was sent', () => {
    const answer = stream()
    answer.onEvent(text('A draft'))
    answer.finish('The answer')
    expect(answer.read()).toBe('The answer')
  })

  it('cites in the order of the calls, not of their results', () => {
    const search = (id: string, phase: 'call' | 'result', results: object[] = []) =>
      ({
        type: 'tool',
        payload: {
          phase,
          toolCallId: id,
          toolName: 'search_workspace',
          success: true,
          output: { success: true, data: { results } },
        },
      }) as StreamEvent
    const found = (count: number, name: string) =>
      Array.from({ length: count }, (_, index) => ({
        citationId: `${name}:${index}`,
        citationUrl: `https://docs.example/${name}/${index}`,
      }))
    const answer = stream()
    for (const event of [
      search('first', 'call'),
      search('second', 'call'),
      search('second', 'result', found(30, 'second')),
      search('first', 'result', found(30, 'first')),
    ])
      answer.onEvent(event)
    answer.onEvent(
      text('See <source>{"id":"second:29"}</source><source>{"id":"first:29"}</source>')
    )
    expect(answer.read()).toBe('See [1](<https://docs.example/first/29>)')
  })

  it('sends nothing early while a protected value is in play, even one split in two', () => {
    const registry = new ResolvedSecretTraceRegistry([
      { name: 'TOKEN', plaintext: 'fixture-protected-value', encryptedValue: 'sealed' },
    ])
    registry.recordResolved('TOKEN', 'fixture-protected-value')
    const answer = stream(registry)
    answer.onEvent(text('It is '))
    answer.onEvent(text('fixture-prot'))
    answer.onEvent(text('ected-value.'))
    expect(answer.updates).toEqual([])
  })
})
