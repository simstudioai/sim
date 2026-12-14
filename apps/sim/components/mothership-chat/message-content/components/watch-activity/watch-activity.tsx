import { useParams } from 'next/navigation'
import { ActivityStatus } from '@/components/ui/activity-status'
import type { TaskBlockInfo } from '@/lib/mothership/request/types'
import { watchLabel } from '@/lib/mothership/tools/client/automated-turn-label'
import { useMothershipTaskStatus } from '@/hooks/queries/mothership-tasks'

interface WatchActivityProps {
  task: TaskBlockInfo
}

/** A watch uses the normal tool row, but remains pending independently of the turn. */
export function WatchActivity({ task: recorded }: WatchActivityProps) {
  const params = useParams<{ workspaceId?: string }>()
  const { data } = useMothershipTaskStatus(recorded)
  const task =
    data && (!recorded.status || recorded.status === 'pending')
      ? { ...recorded, status: data.status, summary: data.summary ?? undefined }
      : recorded
  const pending = task.status === undefined || task.status === 'pending'
  return (
    <div
      data-chat-activity
      aria-busy={pending}
      title={[task.summary, task.note].filter(Boolean).join('\n')}
    >
      <ActivityStatus label={watchLabel(task, params?.workspaceId)} isActive={pending} />
    </div>
  )
}
