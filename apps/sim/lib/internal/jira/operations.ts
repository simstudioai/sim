import type { Logger } from '@sim/logger'
import { createLogger } from '@sim/logger'
import { toArray, toRecord } from '@sim/utils/object'
import { validateAlphanumericId, validateJiraIssueKey } from '@/lib/core/security/input-validation'
import { createJiraClient, type JiraClient } from '@/lib/internal/jira/client'
import { JiraOperationError } from '@/lib/internal/jira/errors'
import type {
  JiraAddAttachmentInput,
  JiraBulkCreateIssuesInput,
  JiraCreateSprintInput,
  JiraUpdateInput,
  JiraWriteInput,
} from '@/lib/internal/jira/input'
import { jiraSprintResponseSchema } from '@/lib/internal/jira/input'
import { MAX_BUFFERED_TRANSFER_BYTES } from '@/lib/uploads/shared/types'
import { processFilesToUserFiles } from '@/lib/uploads/utils/file'
import { downloadServableFileFromStorage } from '@/lib/uploads/utils/file.server'
import { docNotReadyResponse } from '@/lib/uploads/utils/servable-file-response'
import type { FileReader } from '@/lib/workspace-files/file-reader'
import { assertToolFileAccess } from '@/app/api/files/authorization'
import { parseAtlassianErrorMessage, toAdf } from '@/tools/jira/utils'

const logger = createLogger('JiraInternalOperation')

export interface JiraOperationContext {
  userId: string
  workspaceId: string | undefined
  /** Who a file this one embeds is read as. */
  fileReader: FileReader
  requestId: string
  signal?: AbortSignal
}

type JsonObject = Record<string, unknown>

function parseObject(text: string): JsonObject {
  return toRecord(JSON.parse(text))
}

function optionalObject(text: string): JsonObject {
  if (!text) return {}
  try {
    return parseObject(text)
  } catch {
    return {}
  }
}

function nestedString(value: unknown, key: string): string | undefined {
  const nested = toRecord(value)[key]
  return typeof nested === 'string' ? nested : undefined
}

function providerError(
  response: { status: number; statusText: string; text: string },
  includeDetails: boolean
): JiraOperationError {
  const message = parseAtlassianErrorMessage(response.status, response.statusText, response.text)
  return new JiraOperationError(
    response.status,
    includeDetails ? { error: message, details: response.text } : { success: false, error: message }
  )
}

function putOptionalIssueFields(
  fields: JsonObject,
  input: Pick<
    JiraUpdateInput,
    | 'description'
    | 'priority'
    | 'assignee'
    | 'labels'
    | 'components'
    | 'duedate'
    | 'fixVersions'
    | 'environment'
    | 'customFieldId'
    | 'customFieldValue'
  >,
  includeAssignee: boolean
): void {
  if (input.description !== undefined && input.description !== '') {
    fields.description = toAdf(input.description)
  }
  if (input.priority) {
    fields.priority = /^\d+$/.test(input.priority)
      ? { id: input.priority }
      : { name: input.priority }
  }
  if (includeAssignee && input.assignee) fields.assignee = { accountId: input.assignee }
  if (input.labels?.length) fields.labels = input.labels
  if (input.components?.length) fields.components = input.components.map((name) => ({ name }))
  if (input.duedate) fields.duedate = input.duedate
  if (input.fixVersions?.length) {
    fields.fixVersions = input.fixVersions.map((name) => ({ name }))
  }
  if (input.environment !== undefined && input.environment !== '') {
    fields.environment = toAdf(input.environment)
  }
  if (input.customFieldId && input.customFieldValue) {
    const fieldId = input.customFieldId.startsWith('customfield_')
      ? input.customFieldId
      : `customfield_${input.customFieldId}`
    fields[fieldId] = input.customFieldValue
  }
}

function toParentReference(parent: NonNullable<JiraWriteInput['parent']>): unknown {
  if (typeof parent !== 'string') return parent
  return /^\d+$/.test(parent) ? { id: parent } : { key: parent }
}

function toProjectReference(projectId: string): JsonObject {
  const validation = validateAlphanumericId(projectId, 'projectId', 100)
  if (!validation.isValid) throw new JiraOperationError(400, { error: validation.error })
  return /^\d+$/.test(projectId) ? { id: projectId } : { key: projectId }
}

/**
 * Merges `customFields` under the explicit fields. `reserved` names fields an explicit
 * param sets outside this body (the create flow assigns after creation), which
 * `customFields` must not override either.
 */
function putAdditionalFields(
  fields: JsonObject,
  customFields: JsonObject | undefined,
  reserved: string[] = []
): void {
  if (!customFields) return
  for (const [fieldId, value] of Object.entries(customFields)) {
    if (!(fieldId in fields) && !reserved.includes(fieldId)) fields[fieldId] = value
  }
}

async function assignCreatedIssue(
  client: JiraClient,
  issueKey: string,
  assignee: string,
  signal?: AbortSignal
): Promise<boolean> {
  signal?.throwIfAborted()
  try {
    const response = await client.request(
      client.issuePath(`/${issueKey}/assignee`),
      {
        method: 'PUT',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId: assignee }),
      },
      signal
    )
    if (!response.ok) {
      logger.warn('Failed to assign issue after successful creation', {
        status: response.status,
        error: response.text,
      })
      return false
    }
  } catch (error) {
    signal?.throwIfAborted()
    logger.warn('Issue created, but assignment outcome could not be confirmed', { issueKey, error })
    return false
  }
  return true
}

export async function executeJiraWrite(input: JiraWriteInput, context: JiraOperationContext) {
  context.signal?.throwIfAborted()
  const client = await createJiraClient(input, {
    signal: context.signal,
    validateCloudId: true,
  })
  const fields: JsonObject = {
    project: toProjectReference(input.projectId),
    issuetype: { name: input.issueType || 'Task' },
    summary: input.summary,
  }
  putOptionalIssueFields(fields, input, false)
  if (input.parent) fields.parent = toParentReference(input.parent)
  if (input.reporter) fields.reporter = { accountId: input.reporter }
  putAdditionalFields(fields, input.customFields, input.assignee ? ['assignee'] : [])

  const response = await client.request(
    client.issuePath(),
    {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields }),
    },
    context.signal
  )
  if (!response.ok) throw providerError(response, true)

  const data = parseObject(response.text)
  const issueKey = typeof data.key === 'string' ? data.key : 'unknown'
  const assigneeId =
    input.assignee && (await assignCreatedIssue(client, issueKey, input.assignee, context.signal))
      ? input.assignee
      : undefined
  context.signal?.throwIfAborted()

  return {
    success: true,
    output: {
      ts: new Date().toISOString(),
      id: typeof data.id === 'string' ? data.id : '',
      issueKey,
      self: typeof data.self === 'string' ? data.self : '',
      summary: nestedString(data.fields, 'summary') || input.summary || 'Issue created',
      success: true,
      url: `https://${input.domain}/browse/${issueKey}`,
      ...(assigneeId ? { assigneeId } : {}),
      ...(input.assignee && !assigneeId
        ? {
            warning: `Issue ${issueKey} was created, but assignment to ${input.assignee} was not confirmed. Do not recreate the issue.`,
          }
        : {}),
    },
  }
}

/** The issues Jira refused in a bulk create, each with its index in the request. */
function bulkCreateErrors(data: JsonObject) {
  return toArray(data.errors).map((value) => {
    const error = toRecord(value)
    const details = toRecord(error.elementErrors)
    const messages = [
      ...toArray(details.errorMessages).map(String),
      ...Object.entries(toRecord(details.errors)).map(([field, message]) => `${field}: ${message}`),
    ]
    return {
      index: typeof error.failedElementNumber === 'number' ? error.failedElementNumber : -1,
      status: typeof error.status === 'number' ? error.status : null,
      message: messages.join(', ') || 'Jira did not create this issue',
    }
  })
}

/** Creates up to 50 issues in one call. Jira creates the valid ones and reports the rest. */
export async function executeJiraBulkCreateIssues(
  input: JiraBulkCreateIssuesInput,
  context: JiraOperationContext
) {
  const client = await createJiraClient(input, { signal: context.signal, validateCloudId: true })
  const project = toProjectReference(input.projectId)
  const issueUpdates = input.issues.map((issue) => {
    const fields: JsonObject = {
      project,
      issuetype: { name: issue.issueType || 'Task' },
      summary: issue.summary,
    }
    putOptionalIssueFields(fields, issue, false)
    if (issue.assignee) fields.assignee = { id: issue.assignee }
    if (issue.reporter) fields.reporter = { id: issue.reporter }
    if (issue.parent) fields.parent = toParentReference(issue.parent)
    putAdditionalFields(fields, issue.customFields)
    return { fields }
  })

  const response = await client.request(
    client.issuePath('/bulk'),
    {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ issueUpdates }),
    },
    context.signal
  )
  if (!response.ok) {
    const refused = bulkCreateErrors(optionalObject(response.text)).filter(
      ({ index }) => index >= 0
    )
    if (refused.length === 0) throw providerError(response, false)
    throw new JiraOperationError(response.status, {
      success: false,
      error: `No issues were created. ${refused
        .map(({ index, message }) => `Issue ${index + 1}: ${message}`)
        .join('; ')}`,
    })
  }

  const data = parseObject(response.text)
  const issues = toArray(data.issues).map((value) => {
    const issue = toRecord(value)
    const key = typeof issue.key === 'string' ? issue.key : ''
    return {
      id: typeof issue.id === 'string' ? issue.id : '',
      key,
      self: typeof issue.self === 'string' ? issue.self : '',
      url: `https://${input.domain}/browse/${key}`,
    }
  })
  const errors = bulkCreateErrors(data)
  return {
    success: true,
    output: {
      ts: new Date().toISOString(),
      issues,
      errors,
      createdCount: issues.length,
      failedCount: errors.length,
    },
  }
}

export async function executeJiraUpdate(input: JiraUpdateInput, context: JiraOperationContext) {
  context.signal?.throwIfAborted()
  const client = await createJiraClient(input, {
    signal: context.signal,
    validateCloudId: true,
  })
  const issueKeyValidation = validateJiraIssueKey(input.issueKey, 'issueKey')
  if (!issueKeyValidation.isValid) {
    throw new JiraOperationError(400, { error: issueKeyValidation.error })
  }

  const fields: JsonObject = {}
  if (input.summary) fields.summary = input.summary
  putOptionalIssueFields(fields, input, true)
  if (input.parent) fields.parent = toParentReference(input.parent)
  putAdditionalFields(fields, input.customFields)
  const notifyParam =
    input.notifyUsers === false
      ? '?notifyUsers=false'
      : input.notifyUsers === true
        ? '?notifyUsers=true'
        : ''
  const response = await client.request(
    `${client.issuePath(`/${input.issueKey}`)}${notifyParam}`,
    {
      method: 'PUT',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields }),
    },
    context.signal
  )
  if (!response.ok) throw providerError(response, true)

  const data = optionalObject(response.text)
  return {
    success: true,
    output: {
      ts: new Date().toISOString(),
      issueKey: typeof data.key === 'string' ? data.key : input.issueKey,
      summary: nestedString(data.fields, 'summary') || input.summary || 'Issue updated',
      success: true,
    },
  }
}

async function throwResponse(response: Response): Promise<never> {
  let body: unknown
  try {
    body = await response.json()
  } catch {
    body = { success: false, error: response.statusText || 'Jira operation failed' }
  }
  throw new JiraOperationError(response.status, body)
}

function attachmentObject(value: unknown) {
  const object = toRecord(value)
  return {
    id: typeof object.id === 'string' ? object.id : '',
    filename: typeof object.filename === 'string' ? object.filename : '',
    mimeType: typeof object.mimeType === 'string' ? object.mimeType : '',
    size: typeof object.size === 'number' ? object.size : 0,
    content: typeof object.content === 'string' ? object.content : '',
  }
}

export async function executeJiraAddAttachment(
  input: JiraAddAttachmentInput,
  context: JiraOperationContext,
  routeLogger: Logger = logger
) {
  context.signal?.throwIfAborted()
  const issueKeyValidation = validateJiraIssueKey(input.issueKey, 'issueKey')
  if (!issueKeyValidation.isValid) {
    throw new JiraOperationError(400, { error: issueKeyValidation.error })
  }
  const userFiles = processFilesToUserFiles(input.files, context.requestId, routeLogger)
  if (userFiles.length === 0) {
    throw new JiraOperationError(400, {
      success: false,
      error: 'No valid files provided for upload',
    })
  }

  const client = await createJiraClient(input, {
    signal: context.signal,
    validateCloudId: true,
  })
  const formData = new FormData()
  let remainingBytes = MAX_BUFFERED_TRANSFER_BYTES

  for (const file of userFiles) {
    context.signal?.throwIfAborted()
    const denied = await assertToolFileAccess(file.key, context, context.requestId, routeLogger)
    context.signal?.throwIfAborted()
    if (denied) await throwResponse(denied)

    let downloaded: Awaited<ReturnType<typeof downloadServableFileFromStorage>>
    try {
      downloaded = await downloadServableFileFromStorage(file, context.requestId, routeLogger, {
        reader: context.fileReader,
        maxBytes: remainingBytes,
        signal: context.signal,
      })
    } catch (error) {
      const notReady = docNotReadyResponse(error)
      if (notReady) await throwResponse(notReady)
      throw error
    }
    remainingBytes -= downloaded.buffer.length
    formData.append(
      'file',
      new Blob([new Uint8Array(downloaded.buffer)], {
        type: downloaded.contentType || file.type || 'application/octet-stream',
      }),
      file.name
    )
  }

  const response = await client.request(
    client.issuePath(`/${input.issueKey}/attachments`),
    {
      method: 'POST',
      headers: { 'X-Atlassian-Token': 'no-check' },
      body: formData,
    },
    context.signal
  )
  if (!response.ok) throw providerError(response, false)

  const parsed = JSON.parse(response.text) as unknown
  const values = Array.isArray(parsed) ? parsed : []
  const attachments = values.map(attachmentObject)
  return {
    success: true,
    output: {
      ts: new Date().toISOString(),
      issueKey: input.issueKey,
      attachments,
      attachmentIds: attachments.map((attachment) => attachment.id).filter(Boolean),
      files: userFiles,
    },
  }
}

/** Creates a future sprint using Jira Software's native operation. */
export async function executeJiraCreateSprint(
  input: JiraCreateSprintInput,
  context: JiraOperationContext
) {
  const client = await createJiraClient(input, { signal: context.signal, validateCloudId: true })
  const response = await client.request(
    `https://api.atlassian.com/ex/jira/${client.cloudId}/rest/agile/1.0/sprint`,
    {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: input.name,
        originBoardId: input.originBoardId,
        goal: input.goal,
        startDate: input.startDate,
        endDate: input.endDate,
      }),
    },
    context.signal
  )
  if (!response.ok) throw providerError(response, false)
  const sprint = jiraSprintResponseSchema.safeParse(optionalObject(response.text))
  return {
    success: true,
    output: sprint.success
      ? { sprint: sprint.data }
      : {
          warning:
            'Jira confirmed sprint creation, but its details could not be read. Check the board to find the sprint. Do not recreate the sprint.',
        },
  }
}
