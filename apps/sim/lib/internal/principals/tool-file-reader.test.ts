import { describe, expect, it } from 'vitest'
import { createToolFileReader } from '@/lib/internal/principals/tool-file-reader'

describe('createToolFileReader', () => {
  it.each([
    ["the person whose own turn it is, with that person's grants", true],
    ['a stand-in, with no grants', false],
  ])('reads for a direct Chat tool call as %s', async (_label, userIsActing) => {
    const reader = createToolFileReader({
      copilotToolExecution: true,
      userIsActing,
      userId: 'user-1',
      workspaceId: 'workspace-1',
      workflowId: '',
      chatId: 'chat-1',
      toolCallId: 'call-1',
      executorDelegationOrigin: { subjectUserId: 'user-1', workflowId: '' },
    })

    expect(await reader()).toMatchObject({
      kind: 'delegated',
      serviceId: 'copilot',
      subjectUserId: 'user-1',
      workspaceId: 'workspace-1',
      userIsActing,
    })
  })
})
