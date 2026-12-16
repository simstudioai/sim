import { parseAutomatedTurn } from '@/lib/mothership/chat/automated-turn'
import type { TurnOrigin } from '@/lib/mothership/generated/protocol'
import type { TaskBlockInfo } from '@/lib/mothership/request/types'
import { resolveResourceDisplayName } from '@/lib/mothership/tools/client/resource-display'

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
