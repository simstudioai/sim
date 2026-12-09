import type { Artifact, Message, Part, Task } from '@a2a-js/sdk'
import { Role, TaskState } from '@a2a-js/sdk'
import { inputValidationMock } from '@sim/testing/mocks/input-validation.mock'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)

import { taskOutput } from '@/lib/a2a/client'

function textPart(value: string): Part {
  return { content: { $case: 'text', value }, metadata: undefined, filename: '', mediaType: '' }
}

function message(role: Role, parts: Part[]): Message {
  return {
    messageId: 'm-1',
    contextId: 'ctx-1',
    taskId: 'task-1',
    role,
    parts,
    metadata: undefined,
    extensions: [],
    referenceTaskIds: [],
  }
}

function task(opts: {
  state?: TaskState
  statusMessage?: Message
  hasStatus?: boolean
  history?: Message[]
  artifacts?: Artifact[]
}): Task {
  const hasStatus = opts.hasStatus ?? (opts.state !== undefined || opts.statusMessage !== undefined)
  return {
    id: 'task-1',
    contextId: 'ctx-1',
    status: hasStatus
      ? {
          state: opts.state ?? TaskState.TASK_STATE_UNSPECIFIED,
          message: opts.statusMessage,
          timestamp: undefined,
        }
      : undefined,
    artifacts: opts.artifacts ?? [],
    history: opts.history ?? [],
    metadata: undefined,
  }
}

describe('taskOutput', () => {
  it('uses the latest agent message from history for content', () => {
    const out = taskOutput(
      task({
        state: TaskState.TASK_STATE_COMPLETED,
        history: [
          message(Role.ROLE_USER, [textPart('q')]),
          message(Role.ROLE_AGENT, [textPart('first')]),
          message(Role.ROLE_AGENT, [textPart('latest')]),
        ],
      })
    )
    expect(out.content).toBe('latest')
  })
})
