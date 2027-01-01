import { describe, expect, it } from 'vitest'
import { turnRows } from '@/app/workspace/[workspaceId]/home/components/mothership-chat/turn-rows'
import type { ChatMessage } from '@/app/workspace/[workspaceId]/home/types'

const question: ChatMessage = {
  id: 'q',
  streamId: 'q',
  role: 'user',
  requestMode: 'plan',
  content: 'Build the report',
}
const steer: ChatMessage = { id: 's', streamId: 'q', role: 'user', content: 'Use staging' }
const reply: ChatMessage = { id: 'live-q', role: 'assistant', content: 'Working on it' }

describe('turnRows', () => {
  it('keeps a steered reply on its row and paired with its own question, never the steer', () => {
    const rows = turnRows([question, steer, reply])
    expect(rows.keys.at(-1)).toBe(turnRows([question, reply]).keys.at(-1))
    expect(rows.questions.at(-1)).toBe(question)
  })
})
