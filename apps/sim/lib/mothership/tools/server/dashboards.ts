import { mothershipDashboardsInputSchema } from '@/lib/api/contracts/mothership-dashboards'
import {
  readWorkspaceDashboard,
  saveWorkspaceDashboard,
} from '@/lib/dashboards/application/dashboards'
import { executeDashboardUseCase } from '@/lib/mothership/application/execute-dashboard-use-case'
import type { ResourceChange } from '@/lib/mothership/generated/resources'
import type { BaseServerTool } from '@/lib/mothership/tools/server/base-tool'
import { requireInvocationWorkspace } from '@/lib/mothership/tools/server/workspace-scope'

export const dashboardsServerTool: BaseServerTool = {
  name: 'dashboards',
  contentUse: 'none',
  inputSchema: mothershipDashboardsInputSchema,
  writes: (args) => mothershipDashboardsInputSchema.parse(args).action === 'set',
  async execute(raw, context) {
    const input = mothershipDashboardsInputSchema.parse(raw)
    const workspaceId = requireInvocationWorkspace(input, context)
    switch (input.action) {
      case 'get':
        return executeDashboardUseCase(context, readWorkspaceDashboard, { workspaceId })
      case 'set': {
        const result = await executeDashboardUseCase(context, saveWorkspaceDashboard, {
          workspaceId,
          content: input.content,
          expectedRevision: input.expectedRevision,
        })
        const resources: ResourceChange[] = [
          {
            op: 'upsert',
            resource: {
              type: 'dashboard',
              workspaceId,
              id: result.dashboard.id,
              title: result.dashboard.name,
            },
          },
        ]
        return { ...result, resources }
      }
    }
  },
}
