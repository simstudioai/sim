/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest'
import { getActivityHeaderTool } from '@/app/workspace/[workspaceId]/home/components/message-content/components/agent-group/tool-activity-group'
import type { ToolCallData } from '@/app/workspace/[workspaceId]/home/types'

describe('in-progress activity header', () => {
  const streamingCli: ToolCallData = {
    id: 'cli-1',
    toolName: 'sim_cli',
    displayTitle: 'Running CLI command',
    status: 'executing',
  }

  it('holds the earlier call while a refined CLI call waits for its description', () => {
    const earlier: ToolCallData = {
      id: 'cli-0',
      toolName: 'cli_workflows_list',
      displayTitle: 'Listing workflows',
      status: 'success',
      activityDescription: 'Listing workflows',
      params: { args: ['workflows', 'list'] },
    }
    const refined = { ...streamingCli, toolName: 'cli_logs_get', displayTitle: 'Reading run logs' }
    expect(getActivityHeaderTool([earlier, refined], refined)).toBe(earlier)
  })
})
