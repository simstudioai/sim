'use client'

import { useCallback } from 'react'
import { useRouter } from 'next/navigation'
import type { WorkflowLogSummary } from '@/lib/api/contracts/logs'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { MothershipHandoffStorage } from '@/lib/core/utils/browser-storage'
import { sendMothershipMessage } from '@/lib/mothership/events'
import { usePermissionConfig } from '@/hooks/use-permission-config'
import type { ChatContext } from '@/stores/panel'

type FixableRun = Pick<WorkflowLogSummary, 'status' | 'executionId' | 'trigger' | 'workflow'>

/**
 * "Fix in chat" for a failed run, shared by the details panel and the row menu.
 *
 * `canFixInChat` asks whether a run can be handed off: Chat is on and open to this person, the
 * run failed, and it is a real run with an `executionId` (a Chat job can't be debugged from inside
 * itself). `fixInChat` hands the run to Chat, tagged by `executionId`. A mounted chat (the run
 * viewed inside Chat's resource panel) takes the message directly; otherwise a one-shot handoff is stored and a fresh
 * chat picks it up on mount. Navigation waits on a successful store, so a failed write never
 * strands the user on an empty chat.
 */
export function useFixRunInChat(workspaceId: string) {
  const router = useRouter()
  const { chatEnabled } = useDeploymentShape()
  const { config } = usePermissionConfig()
  const chatAvailable = chatEnabled && !config.hideCopilot

  const canFixInChat = useCallback(
    (run: FixableRun) =>
      chatAvailable && run.status === 'failed' && !!run.executionId && run.trigger !== 'mothership',
    [chatAvailable]
  )

  const fixInChat = useCallback(
    (run: FixableRun) => {
      if (!run.executionId) return
      const workflowName = run.workflow?.name?.trim() || null
      const context: ChatContext = {
        kind: 'logs',
        executionId: run.executionId,
        label: workflowName ?? 'this run',
      }
      const message = workflowName
        ? `The "${workflowName}" workflow run failed. Investigate the error in this run and help me fix it.`
        : 'This workflow run failed. Investigate the error in this run and help me fix it.'
      if (sendMothershipMessage({ content: message, contexts: [context] })) return
      if (MothershipHandoffStorage.store({ message, contexts: [context] }, workspaceId)) {
        router.push(`/workspace/${workspaceId}/home`)
      }
    },
    [workspaceId, router]
  )

  return { canFixInChat, fixInChat }
}
