import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import type { z } from 'zod'
import { DEFAULT_MAX_JSON_BODY_BYTES } from '@/lib/api/server/validation'
import { isPayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import { JiraOperationError } from '@/lib/internal/jira/errors'
import {
  jiraAddAttachmentInputSchema,
  jiraBulkCreateIssuesInputSchema,
  jiraCreateSprintInputSchema,
  jiraUpdateInputSchema,
  jiraWriteInputSchema,
} from '@/lib/internal/jira/input'
import {
  executeJiraAddAttachment,
  executeJiraBulkCreateIssues,
  executeJiraCreateSprint,
  executeJiraUpdate,
  executeJiraWrite,
  type JiraOperationContext,
} from '@/lib/internal/jira/operations'
import { createToolFileReader } from '@/lib/internal/principals/tool-file-reader'
import type {
  InternalToolOperationCall,
  InternalToolOperationHandler,
} from '@/lib/internal/tool-operations/types'

const logger = createLogger('JiraToolExecution')

function unauthorizedResponse(toolId: string): Response {
  return toolId === 'jira_add_attachment'
    ? Response.json({ success: false, error: 'Unauthorized' }, { status: 401 })
    : Response.json({ error: 'Unauthorized' }, { status: 401 })
}

function validateInput<S extends z.ZodType>(schema: S, input: unknown): z.output<S> | Response {
  const parsed = schema.safeParse(input)
  return parsed.success
    ? parsed.data
    : Response.json(
        { error: 'Invalid request data', details: parsed.error.issues },
        { status: 400 }
      )
}

/** Names each invalid issue (from 1) and field, so a refused bulk create says what to correct. */
function describeBulkCreateIssue({ path, message }: z.core.$ZodIssue): string {
  const [root, index, ...field] = path
  if (root !== 'issues' || typeof index !== 'number') return `${path.join('.')}: ${message}`
  return [`Issue ${index + 1}`, field.join('.'), message].filter(Boolean).join(': ')
}

async function dispatch(
  request: InternalToolOperationCall,
  context: JiraOperationContext
): Promise<unknown | Response> {
  switch (request.toolId) {
    case 'jira_create_sprint': {
      const input = validateInput(jiraCreateSprintInputSchema, request.input)
      return input instanceof Response ? input : executeJiraCreateSprint(input, context)
    }
    case 'jira_write': {
      const input = validateInput(jiraWriteInputSchema, request.input)
      return input instanceof Response ? input : executeJiraWrite(input, context)
    }
    case 'jira_bulk_create_issues': {
      const parsed = jiraBulkCreateIssuesInputSchema.safeParse(request.input)
      if (!parsed.success) {
        const problems = parsed.error.issues.map(describeBulkCreateIssue).join('; ')
        return Response.json(
          { success: false, error: `No issues were created. ${problems}` },
          { status: 400 }
        )
      }
      return executeJiraBulkCreateIssues(parsed.data, context)
    }
    case 'jira_update': {
      const input = validateInput(jiraUpdateInputSchema, request.input)
      return input instanceof Response ? input : executeJiraUpdate(input, context)
    }
    case 'jira_add_attachment': {
      const input = validateInput(jiraAddAttachmentInputSchema, request.input)
      return input instanceof Response ? input : executeJiraAddAttachment(input, context)
    }
    default:
      return Response.json(
        { success: false, error: `Unsupported Jira tool: ${request.toolId}` },
        { status: 500 }
      )
  }
}

function unexpectedErrorResponse(request: InternalToolOperationCall, error: unknown): Response {
  const message = getErrorMessage(error, 'Internal server error')
  logger.error('Jira operation failed', {
    error: message,
    requestId: request.requestId,
    toolId: request.toolId,
  })
  const body =
    request.toolId === 'jira_add_attachment'
      ? { success: false, error: message }
      : { error: message, success: false }
  return Response.json(body, { status: isPayloadSizeLimitError(error) ? 413 : 500 })
}

export const executeJiraTool: InternalToolOperationHandler = async (request) => {
  request.signal?.throwIfAborted()
  if (!request.context.userId) return unauthorizedResponse(request.toolId)

  let serializedInput: string
  try {
    serializedInput = JSON.stringify(request.input) ?? ''
  } catch {
    return Response.json({ error: 'Invalid request data' }, { status: 400 })
  }
  if (Buffer.byteLength(serializedInput, 'utf8') > DEFAULT_MAX_JSON_BODY_BYTES) {
    return Response.json(
      {
        error: `Request body exceeds the maximum allowed size of ${DEFAULT_MAX_JSON_BODY_BYTES} bytes`,
      },
      { status: 413 }
    )
  }

  try {
    const result = await dispatch(request, {
      userId: request.context.userId,
      workspaceId: request.context.workspaceId,
      fileReader: createToolFileReader(request.context),
      requestId: request.requestId,
      signal: request.signal,
    })
    request.signal?.throwIfAborted()
    return result instanceof Response ? result : Response.json(result)
  } catch (error) {
    request.signal?.throwIfAborted()
    if (error instanceof JiraOperationError) {
      return Response.json(error.body, { status: error.status })
    }
    return unexpectedErrorResponse(request, error)
  }
}
