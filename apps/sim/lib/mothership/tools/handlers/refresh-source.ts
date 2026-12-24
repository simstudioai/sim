import { executeCopilotSourceRefresh } from '@/lib/mothership/sources/application/refresh'
import type {
  ToolExecutionContext,
  ToolExecutionResult,
} from '@/lib/mothership/tool-executor/types'

/** Brings one document the assistant cites up to date, if the person asking can open it. */
export async function executeRefreshSource(
  params: Record<string, unknown>,
  context: ToolExecutionContext
): Promise<ToolExecutionResult> {
  if (typeof params.ref !== 'string' || !params.ref.trim())
    return { success: false, error: 'refresh_source requires a ref.' }
  const status = await executeCopilotSourceRefresh(context, params.ref, context.abortSignal)
  return { success: true, output: { status } }
}
