import type { TurnOrigin } from '@/lib/mothership/generated/protocol'
import type { TaskBlockInfo } from '@/lib/mothership/request/types'
import { resolveResourceDisplayName } from '@/lib/mothership/tools/client/resource-display'

/**
 * What a turn that automation opened was about: the background task whose notification woke
 * the chat, or the scheduled job whose run it is. Read back from the turn's message, the only
 * record a persisted automated turn keeps.
 */
export type AutomatedTurn =
  | { origin: 'task'; task: TaskBlockInfo }
  | { origin: 'job'; title: string; run: string }

/** Mothership's `notificationText`: `Task <id> (<target>) <status>: <summary>`. */
const TASK_LINE = /^Task (\S+) \((.+?)\) (completed|failed|stopped|expired): (.*)$/
const TIMER_TARGET = /^timer set for (\S+)$/
const WORKFLOW_TARGET = /^workflow run (\S+)(?: of workflow (\S+))?(?: in workspace (\S+))?$/
const NOTE_PREFIX = 'Your note when you armed it: '
/** The job brief's first line (`lib/mothership/jobs/brief.ts`). */
const JOB_LINE = /^Job: (.+) \((Run \d+(?: of \d+)?), scheduled for [^)]+\)$/

function parseTarget(target: string): Pick<TaskBlockInfo, 'kind' | 'target'> | undefined {
  const timer = TIMER_TARGET.exec(target)
  if (timer) return { kind: 'timer', target: { firesAt: timer[1] } }
  const run = WORKFLOW_TARGET.exec(target)
  if (!run) return undefined
  return {
    kind: 'workflow_run',
    target: {
      executionId: run[1],
      ...(run[2] ? { workflowId: run[2] } : {}),
      ...(run[3] ? { workspaceId: run[3] } : {}),
    },
  }
}

/** Returns undefined when the message is not in a shape this version knows, so the row falls back. */
export function parseAutomatedTurn(origin: TurnOrigin, content: string): AutomatedTurn | undefined {
  const lines = content.split('\n')
  if (origin === 'job') {
    const job = JOB_LINE.exec(lines[0] ?? '')
    return job ? { origin, title: job[1], run: job[2] } : undefined
  }
  const match = lines.map((line) => TASK_LINE.exec(line)).find((found) => found !== null)
  if (!match) return undefined
  const target = parseTarget(match[2])
  if (!target) return undefined
  const note = lines.find((line) => line.startsWith(NOTE_PREFIX))?.slice(NOTE_PREFIX.length) ?? ''
  return {
    origin,
    task: {
      taskId: match[1],
      ...target,
      note,
      status: match[3] as NonNullable<TaskBlockInfo['status']>,
      summary: match[4],
    },
  }
}

/** A task's one-line state, shared by its watch row and the turn its notification opens. */
export function watchLabel(task: TaskBlockInfo, routedWorkspaceId?: string): string {
  const status = task.status ?? 'pending'
  if (task.kind === 'workflow_run') {
    const workspaceId =
      typeof task.target.workspaceId === 'string' ? task.target.workspaceId : routedWorkspaceId
    const name = resolveResourceDisplayName('workflow', task.target.workflowId, { workspaceId })
    const target = name ? `workflow run: ${name}` : 'workflow run'
    return {
      pending: `Waiting for ${target}`,
      completed: `Completed ${target}`,
      failed: `Failed ${target}`,
      stopped: `Stopped watching ${target}`,
      expired: `Watch expired for ${target}`,
    }[status]
  }
  const at = typeof task.target.firesAt === 'string' ? new Date(task.target.firesAt) : undefined
  const time =
    at && Number.isFinite(at.getTime())
      ? at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : undefined
  if (status === 'pending') return time ? `Waiting until ${time}` : 'Waiting for timer'
  const label = {
    completed: 'Timer finished',
    failed: 'Timer failed',
    stopped: 'Timer stopped',
    expired: 'Timer expired',
  }[status]
  return time ? `${label} · ${time}` : label
}

/**
 * How a turn automation opened reads in the transcript: what sent it, and the line it carries. A
 * background task reads as its watch row does; a scheduled job reads its title and run. A message
 * in a shape this version does not know falls back to a plain line.
 */
export function describeAutomatedTurn(
  origin: TurnOrigin,
  content: string,
  workspaceId?: string
): { label: string; text: string; note?: string } {
  const turn = parseAutomatedTurn(origin, content)
  if (turn?.origin === 'task') {
    return {
      label: 'Background task',
      text: watchLabel(turn.task, workspaceId),
      note: turn.task.note || undefined,
    }
  }
  if (turn?.origin === 'job') return { label: `Scheduled job · ${turn.run}`, text: turn.title }
  return origin === 'task'
    ? { label: 'Background task', text: 'Task finished' }
    : { label: 'Scheduled job', text: 'Run started' }
}
