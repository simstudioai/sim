'use client'

import { useState } from 'react'
import { ActivityStatus } from '@/components/ui/activity-status'
import { countLabel } from '@/lib/core/utils/count-label'
import { getToolStatusDisplayTitle } from '@/lib/mothership/tools/display'
import type { ChatToolCall } from '@/app/(interfaces)/chat/components/message/message'
import { ActivityDisclosure } from '@/app/workspace/[workspaceId]/home/components/message-content/components/agent-group/activity-disclosure'

function toolLabel(tool: ChatToolCall): string {
  return getToolStatusDisplayTitle(tool.displayName, tool.status, tool.name)
}

interface ChatToolActivityProps {
  toolCalls: ChatToolCall[]
  isStreaming: boolean
}

/**
 * A reply's tool calls as the in-app chat shows them: one activity row, named for the call in
 * progress, that opens onto a row per call when there are several.
 */
export function ChatToolActivity({ toolCalls, isStreaming }: ChatToolActivityProps) {
  const [expanded, setExpanded] = useState(false)
  const running = toolCalls.filter((tool) => tool.status === 'running').at(-1)
  const headerTool = toolCalls.length === 1 ? toolCalls[0] : running

  return (
    <ActivityDisclosure
      header={
        <ActivityStatus
          label={headerTool ? toolLabel(headerTool) : countLabel(toolCalls.length, 'tool call')}
          isActive={running !== undefined}
        />
      }
      collapsible={toolCalls.length > 1}
      expanded={expanded}
      onToggle={() => setExpanded(!expanded)}
      isStreaming={isStreaming}
    >
      <div className='flex min-w-0 flex-col gap-2'>
        {toolCalls.map((tool) => (
          <ActivityStatus
            key={tool.key}
            label={toolLabel(tool)}
            isActive={tool.status === 'running'}
          />
        ))}
      </div>
    </ActivityDisclosure>
  )
}
