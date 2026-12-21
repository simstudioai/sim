import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { isRecordLike, toRecord } from '@sim/utils/object'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { isPayloadSizeLimitError, readResponseJsonWithLimit } from '@/lib/core/utils/stream-limits'
import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import {
  DRIVE_UPLOAD_FRAGMENT_BYTES,
  GraphUploadSessionError,
  uploadToGraphSession,
} from '@/lib/internal/microsoft-graph/upload-session'
import {
  MicrosoftTeamsClient,
  type MicrosoftTeamsGraphObject,
} from '@/lib/internal/microsoft-teams/client'
import { MicrosoftTeamsOperationError } from '@/lib/internal/microsoft-teams/errors'
import {
  parseMentionNames,
  rewritesTeamsMessage,
} from '@/lib/internal/microsoft-teams/message-rewrite'
import type {
  MicrosoftTeamsCreateChannelInput,
  MicrosoftTeamsCreateChatInput,
  MicrosoftTeamsWriteChannelInput,
  MicrosoftTeamsWriteChatInput,
} from '@/lib/internal/microsoft-teams/schema'
import {
  createInternalToolFilesResult,
  type InternalToolFile,
} from '@/lib/internal/tool-operations/file-result'
import { MAX_BUFFERED_TRANSFER_BYTES } from '@/lib/uploads/shared/types'
import { docNotReadyMessage, isDocNotReadyError } from '@/lib/uploads/utils/doc-not-ready'
import { processFilesToUserFiles } from '@/lib/uploads/utils/file'
import { downloadServableFileFromStorage } from '@/lib/uploads/utils/file.server'
import type { FileReader } from '@/lib/workspace-files/file-reader'
import { assertToolFileAccess } from '@/app/api/files/authorization'
import type { UserFile } from '@/executor/types'
import { conversationMember } from '@/tools/microsoft_teams/utils'

const MAX_GRAPH_RESPONSE_BYTES = 2 * 1024 * 1024
/** Graph allows a simple PUT up to 250 MB, but files over 4 MB use a session so each request stays small. */
const MAX_SIMPLE_UPLOAD_BYTES = 4 * 1024 * 1024

const logger = createLogger('MicrosoftTeamsOperations')

interface GraphResponse {
  id?: string
  error?: { message?: string }
}

export interface MicrosoftTeamsOperationContext {
  requestId?: string
  signal?: AbortSignal
  userId?: string
  workspaceId: string | undefined
  /** Who a file this one embeds is read as. */
  fileReader: FileReader
}

interface TeamsAttachmentRef {
  id: string
  contentType: 'reference'
  contentUrl: string
  name: string
}

interface TeamMember {
  id: string
  displayName: string
  userIdentityType?: string
}

interface TeamsMention {
  id: number
  mentionText: string
  mentioned:
    | { user: { id: string; displayName: string; userIdentityType: string } }
    | { application: { displayName: string; id: string; applicationIdentityType: 'bot' } }
}

interface MentionResult {
  mentions: TeamsMention[]
  hasMentions: boolean
  updatedContent: string
}

function optionalString(data: MicrosoftTeamsGraphObject, key: string): string | undefined {
  return typeof data[key] === 'string' ? data[key] : undefined
}

function nestedObject(data: MicrosoftTeamsGraphObject, key: string): MicrosoftTeamsGraphObject {
  return toRecord(data[key])
}

function requiredId(value: string, label: string): string {
  const id = value.trim()
  if (!id) throw new MicrosoftTeamsOperationError(`${label} is required`, 400)
  return id
}

function fileSizeError(file: UserFile, observedBytes = file.size): MicrosoftTeamsOperationError {
  const sizeMB = (observedBytes / (1024 * 1024)).toFixed(2)
  const limitMB = MAX_BUFFERED_TRANSFER_BYTES / (1024 * 1024)
  return new MicrosoftTeamsOperationError(
    `File "${file.name}" (${sizeMB}MB) exceeds the ${limitMB}MB limit for Teams attachments. Use smaller files or upload to SharePoint/OneDrive first.`,
    413
  )
}

function totalSizeError(): MicrosoftTeamsOperationError {
  return new MicrosoftTeamsOperationError('Teams attachments exceed the upload size limit', 413)
}

/**
 * Graph needs `Files.ReadWrite` to put a file in the sender's OneDrive, so a 401 or 403 from the
 * upload calls means the connection lacks it and a reconnect fixes it.
 */
function uploadError(status: number, message: string): MicrosoftTeamsOperationError {
  if (status === 401 || status === 403) {
    return new MicrosoftTeamsOperationError(
      'Microsoft Teams is not allowed to upload files to your OneDrive. Reconnect Microsoft Teams to send files.',
      403
    )
  }
  return new MicrosoftTeamsOperationError(`Failed to upload file to Teams: ${message}`, 500)
}

/**
 * Puts a message attachment in the sender's OneDrive under `TeamsAttachments`, replacing a file of
 * the same name, and returns the new drive item.
 *
 * @see https://learn.microsoft.com/en-us/graph/api/driveitem-put-content
 * @see https://learn.microsoft.com/en-us/graph/api/driveitem-createuploadsession
 */
async function uploadToOneDrive(
  client: MicrosoftTeamsClient,
  fileName: string,
  buffer: Buffer,
  contentType: string,
  signal?: AbortSignal
): Promise<MicrosoftTeamsGraphObject> {
  const itemPath = `/me/drive/root:/TeamsAttachments/${encodeURIComponent(fileName)}:`
  try {
    if (buffer.length <= MAX_SIMPLE_UPLOAD_BYTES) {
      return await client.json(
        `${itemPath}/content`,
        {
          method: 'PUT',
          headers: { 'Content-Type': contentType },
          body: new Uint8Array(buffer),
        },
        'Unknown error',
        signal
      )
    }
    const session = await client.json(
      `${itemPath}/createUploadSession`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': 'replace' } }),
      },
      'Unknown error',
      signal
    )
    const uploadUrl = optionalString(session, 'uploadUrl')
    if (!uploadUrl) {
      throw new GraphUploadSessionError('Microsoft Graph did not return an upload URL', 502)
    }
    return await uploadToGraphSession({
      uploadUrl,
      content: [buffer],
      totalBytes: buffer.length,
      fragmentBytes: DRIVE_UPLOAD_FRAGMENT_BYTES,
      signal,
    })
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof MicrosoftTeamsOperationError)
      throw uploadError(error.status, error.message)
    if (error instanceof GraphUploadSessionError) {
      throw new MicrosoftTeamsOperationError(
        `Failed to upload file to Teams: ${error.message}`,
        500
      )
    }
    throw uploadError(500, getErrorMessage(error, 'Unknown error'))
  }
}

async function uploadFilesForMessage(
  rawFiles: NonNullable<MicrosoftTeamsWriteChatInput['files']>,
  client: MicrosoftTeamsClient,
  context: MicrosoftTeamsOperationContext
): Promise<{ attachments: TeamsAttachmentRef[]; files: InternalToolFile[] }> {
  if (rawFiles.length === 0) return { attachments: [], files: [] }
  if (!context.userId) throw new MicrosoftTeamsOperationError('Authentication required', 401)
  const requestId = context.requestId || 'microsoft-teams-operation'
  const userFiles = processFilesToUserFiles(rawFiles, requestId, logger)
  const attachments: TeamsAttachmentRef[] = []
  const files: InternalToolFile[] = []
  let totalBytes = 0

  for (const file of userFiles) {
    context.signal?.throwIfAborted()
    if (file.size > MAX_BUFFERED_TRANSFER_BYTES) throw fileSizeError(file)
    if (totalBytes + file.size > MAX_BUFFERED_TRANSFER_BYTES) throw totalSizeError()
    const denied = await assertToolFileAccess(
      file.key,
      { userId: context.userId, workspaceId: context.workspaceId },
      requestId,
      logger
    )
    context.signal?.throwIfAborted()
    if (denied) throw new MicrosoftTeamsOperationError('File not found', denied.status)

    let buffer: Buffer
    let contentType: string
    try {
      const remainingBudget = MAX_BUFFERED_TRANSFER_BYTES - totalBytes
      const downloaded = await downloadServableFileFromStorage(file, requestId, logger, {
        reader: context.fileReader,
        maxBytes: remainingBudget,
        signal: context.signal,
      })
      buffer = downloaded.buffer
      contentType = downloaded.contentType || file.type || 'application/octet-stream'
    } catch (error) {
      context.signal?.throwIfAborted()
      if (isDocNotReadyError(error)) {
        throw new MicrosoftTeamsOperationError(docNotReadyMessage(), 409)
      }
      if (isPayloadSizeLimitError(error) && totalBytes > 0) throw totalSizeError()
      if (isPayloadSizeLimitError(error)) {
        throw fileSizeError(file, error.observedBytes ?? file.size)
      }
      throw error
    }
    totalBytes += buffer.length
    files.push({
      name: file.name,
      mimeType: contentType,
      buffer,
    })

    const uploaded = await uploadToOneDrive(client, file.name, buffer, contentType, context.signal)
    const uploadedId = optionalString(uploaded, 'id')
    if (!uploadedId) {
      throw new MicrosoftTeamsOperationError('Failed to upload file to Teams: Unknown error', 500)
    }

    let details: MicrosoftTeamsGraphObject
    try {
      details = await client.json(
        `/me/drive/items/${encodeURIComponent(uploadedId)}?select=id,name,webDavUrl,eTag,size`,
        { method: 'GET' },
        'Unknown error',
        context.signal
      )
    } catch (error) {
      context.signal?.throwIfAborted()
      const message =
        error instanceof MicrosoftTeamsOperationError ? error.message : 'Unknown error'
      throw new MicrosoftTeamsOperationError(`Failed to get file details: ${message}`, 500)
    }
    const webDavUrl = optionalString(details, 'webDavUrl')
    if (!webDavUrl) {
      throw new MicrosoftTeamsOperationError(
        `Failed to get file URL for attachment "${file.name}". The file was uploaded but Teams attachment reference could not be created.`,
        500
      )
    }
    const detailId = optionalString(details, 'id') || uploadedId
    const eTag = optionalString(details, 'eTag')
    attachments.push({
      id: eTag?.match(/\{([a-f0-9-]+)\}/i)?.[1] || detailId,
      contentType: 'reference',
      contentUrl: webDavUrl,
      name: file.name,
    })
  }
  return { attachments, files }
}

async function resolveMentions(
  content: string,
  membersPath: string,
  client: MicrosoftTeamsClient,
  signal?: AbortSignal
): Promise<MentionResult> {
  const parsed = parseMentionNames(content)
  if (parsed.length === 0) return { mentions: [], hasMentions: false, updatedContent: content }
  const data = await client.json(membersPath, { method: 'GET' }, 'Failed to list members', signal)
  const rawMembers = Array.isArray(data.value) ? data.value : []
  const members: TeamMember[] = rawMembers.flatMap((value) => {
    if (!isRecordLike(value)) return []
    const id = optionalString(value, 'id')
    if (!id) return []
    return [
      {
        id,
        displayName: optionalString(value, 'displayName') || '',
        userIdentityType: optionalString(value, 'userIdentityType'),
      },
    ]
  })
  const mentions: TeamsMention[] = []
  const resolvedTags = new Set<string>()
  let updatedContent = content
  for (const mention of parsed) {
    if (resolvedTags.has(mention.tag)) continue
    const normalizedName = mention.name.toLowerCase()
    const member = members.find(
      (candidate) => candidate.displayName.toLowerCase() === normalizedName
    )
    if (!member) continue
    mentions.push(
      member.userIdentityType === 'bot'
        ? {
            id: mention.id,
            mentionText: mention.name,
            mentioned: {
              application: {
                displayName: member.displayName,
                id: member.id,
                applicationIdentityType: 'bot',
              },
            },
          }
        : {
            id: mention.id,
            mentionText: mention.name,
            mentioned: {
              user: {
                id: member.id,
                displayName: member.displayName,
                userIdentityType: member.userIdentityType || 'aadUser',
              },
            },
          }
    )
    resolvedTags.add(mention.tag)
    updatedContent = updatedContent.replaceAll(
      mention.tag,
      `<at id="${mention.id}">${mention.name}</at>`
    )
  }
  return { mentions, hasMentions: mentions.length > 0, updatedContent }
}

async function sendMessage(args: {
  accessToken: string
  content: string
  contentType: MicrosoftTeamsWriteChatInput['contentType']
  files: MicrosoftTeamsWriteChatInput['files']
  messagePath: string
  membersPath: string
  context: MicrosoftTeamsOperationContext
  plainMetadata: (data: MicrosoftTeamsGraphObject) => Record<string, unknown>
  enhancedMetadata: (data: MicrosoftTeamsGraphObject) => Record<string, unknown>
}) {
  const enhanced = rewritesTeamsMessage(args.content, args.files)
  const requestedContentType: 'text' | 'html' = args.contentType === 'html' ? 'html' : 'text'
  const client = new MicrosoftTeamsClient(args.accessToken)
  if (!enhanced) {
    const data = await client.json(
      args.messagePath,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          body: { contentType: requestedContentType, content: args.content },
        }),
      },
      'Failed to send Teams message',
      args.context.signal
    )
    const metadata = args.plainMetadata(data)
    return {
      success: true as const,
      output: { updatedContent: true, metadata, ...metadata },
    }
  }

  const uploaded = await uploadFilesForMessage(args.files || [], client, args.context)
  let messageContent = args.content
  let contentType: 'text' | 'html' = requestedContentType
  let mentionResult: MentionResult = {
    mentions: [],
    hasMentions: false,
    updatedContent: args.content,
  }
  try {
    mentionResult = await resolveMentions(
      args.content,
      args.membersPath,
      client,
      args.context.signal
    )
  } catch (error) {
    args.context.signal?.throwIfAborted()
    logger.warn('Failed to resolve Teams mentions; continuing without them', {
      error: getErrorMessage(error),
      requestId: args.context.requestId,
    })
  }
  if (mentionResult.hasMentions) {
    contentType = 'html'
    messageContent = mentionResult.updatedContent
  }
  if (uploaded.attachments.length > 0) {
    contentType = 'html'
    const tags = uploaded.attachments
      .map((attachment) => `<attachment id="${attachment.id}"></attachment>`)
      .join(' ')
    messageContent = `${messageContent}<br/>${tags}`
  }
  const body: Record<string, unknown> = { body: { contentType, content: messageContent } }
  if (uploaded.attachments.length > 0) body.attachments = uploaded.attachments
  if (mentionResult.mentions.length > 0) body.mentions = mentionResult.mentions
  const data = await client.json(
    args.messagePath,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    'Failed to send Teams message',
    args.context.signal
  )
  const metadata = {
    ...args.enhancedMetadata(data),
    attachmentCount: uploaded.attachments.length,
  }
  const output = { updatedContent: true, metadata, ...metadata }
  if (uploaded.files.length === 0) {
    return { success: true as const, output: { ...output, files: [] } }
  }
  return createInternalToolFilesResult(uploaded.files, (files) => ({
    success: true,
    output: { ...output, files },
  }))
}

export async function writeMicrosoftTeamsChatMessage(
  input: MicrosoftTeamsWriteChatInput,
  context: MicrosoftTeamsOperationContext
) {
  context.signal?.throwIfAborted()
  const chatId = requiredId(input.chatId, 'Chat ID')
  return sendMessage({
    accessToken: input.accessToken,
    content: input.content,
    contentType: input.contentType,
    files: input.files,
    messagePath: `/chats/${encodeURIComponent(chatId)}/messages`,
    membersPath: `/chats/${encodeURIComponent(chatId)}/members`,
    context,
    plainMetadata: (data) => ({
      messageId: optionalString(data, 'id') || '',
      chatId: optionalString(data, 'chatId') || '',
      content: optionalString(nestedObject(data, 'body'), 'content') || input.content,
      createdTime: optionalString(data, 'createdDateTime') || new Date().toISOString(),
      url: optionalString(data, 'webUrl') || '',
    }),
    enhancedMetadata: (data) => ({
      messageId: optionalString(data, 'id'),
      chatId: optionalString(data, 'chatId') || input.chatId,
      content: optionalString(nestedObject(data, 'body'), 'content') || input.content,
      createdTime: optionalString(data, 'createdDateTime') || new Date().toISOString(),
      url: optionalString(data, 'webUrl') || '',
    }),
  })
}

export async function writeMicrosoftTeamsChannelMessage(
  input: MicrosoftTeamsWriteChannelInput,
  context: MicrosoftTeamsOperationContext
) {
  context.signal?.throwIfAborted()
  const teamId = requiredId(input.teamId, 'Team ID')
  const channelId = requiredId(input.channelId, 'Channel ID')
  return sendMessage({
    accessToken: input.accessToken,
    content: input.content,
    contentType: input.contentType,
    files: input.files,
    messagePath: `/teams/${encodeURIComponent(teamId)}/channels/${encodeURIComponent(channelId)}/messages`,
    membersPath: `/teams/${encodeURIComponent(teamId)}/channels/${encodeURIComponent(channelId)}/members`,
    context,
    plainMetadata: (data) => {
      const identity = nestedObject(data, 'channelIdentity')
      return {
        messageId: optionalString(data, 'id') || '',
        teamId: optionalString(identity, 'teamId') || '',
        channelId: optionalString(identity, 'channelId') || '',
        content: optionalString(nestedObject(data, 'body'), 'content') || input.content,
        createdTime: optionalString(data, 'createdDateTime') || new Date().toISOString(),
        url: optionalString(data, 'webUrl') || '',
      }
    },
    enhancedMetadata: (data) => {
      const identity = nestedObject(data, 'channelIdentity')
      return {
        messageId: optionalString(data, 'id'),
        teamId: optionalString(identity, 'teamId') || input.teamId,
        channelId: optionalString(identity, 'channelId') || input.channelId,
        content: optionalString(nestedObject(data, 'body'), 'content') || input.content,
        createdTime: optionalString(data, 'createdDateTime') || new Date().toISOString(),
        url: optionalString(data, 'webUrl') || '',
      }
    },
  })
}

export interface MicrosoftTeamsDeleteChatMessageInput {
  accessToken: string
  chatId: string
  messageId: string
}

async function readGraphResponse(response: Response, signal?: AbortSignal): Promise<GraphResponse> {
  if (response.status === 204) return {}
  return readResponseJsonWithLimit<GraphResponse>(response, {
    maxBytes: MAX_GRAPH_RESPONSE_BYTES,
    label: 'Microsoft Graph response',
    signal,
  }).catch(() => ({}))
}

export async function deleteMicrosoftTeamsChatMessage(
  input: MicrosoftTeamsDeleteChatMessageInput,
  context: MicrosoftTeamsOperationContext
) {
  context.signal?.throwIfAborted()
  const chatId = input.chatId.trim()
  const messageId = input.messageId.trim()
  if (!chatId || !messageId) {
    throw new MicrosoftTeamsOperationError('Chat ID and Message ID are required', 400)
  }

  const meResponse = await outboundFetch(microsoftGraphUrl('/v1.0/me'), {
    headers: { Authorization: `Bearer ${input.accessToken}` },
    signal: context.signal,
  })
  const me = await readGraphResponse(meResponse, context.signal)
  if (!meResponse.ok || !me.id) {
    throw new MicrosoftTeamsOperationError(
      me.error?.message || 'Failed to get user information',
      meResponse.status
    )
  }

  const response = await outboundFetch(
    microsoftGraphUrl(
      `/v1.0/users/${encodeURIComponent(me.id)}/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/softDelete`
    ),
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
      signal: context.signal,
    }
  )
  if (!response.ok) {
    const error = await readGraphResponse(response, context.signal)
    throw new MicrosoftTeamsOperationError(
      error.error?.message || 'Failed to delete Teams message',
      response.status
    )
  }
  return {
    success: true,
    output: {
      deleted: true,
      messageId,
      metadata: { messageId, chatId },
    },
  }
}

interface SignedInUser {
  id: string
  identifiers: Set<string>
}

async function getSignedInUser(
  client: MicrosoftTeamsClient,
  signal?: AbortSignal
): Promise<SignedInUser> {
  const me = await client.json(
    '/me?$select=id,userPrincipalName,mail',
    { method: 'GET' },
    'Failed to get user information',
    signal
  )
  const id = optionalString(me, 'id')
  if (!id) throw new MicrosoftTeamsOperationError('Failed to get user information', 502)
  const identifiers = [id, optionalString(me, 'userPrincipalName'), optionalString(me, 'mail')]
  return {
    id,
    identifiers: new Set(identifiers.flatMap((value) => (value ? [value.toLowerCase()] : []))),
  }
}

function parseMemberList(value: string): string[] {
  const members = new Map<string, string>()
  for (const member of value.split(',')) {
    const trimmed = member.trim()
    if (trimmed && !members.has(trimmed.toLowerCase())) members.set(trimmed.toLowerCase(), trimmed)
  }
  return [...members.values()]
}

/**
 * Creates a one-on-one or group chat. Graph requires every participant, the signed-in user
 * included, in the member list, and returns the existing chat when a one-on-one chat already
 * exists between the two users.
 *
 * @see https://learn.microsoft.com/en-us/graph/api/chat-post
 */
export async function createMicrosoftTeamsChat(
  input: MicrosoftTeamsCreateChatInput,
  context: MicrosoftTeamsOperationContext
) {
  context.signal?.throwIfAborted()
  const client = new MicrosoftTeamsClient(input.accessToken)
  const me = await getSignedInUser(client, context.signal)
  const others = parseMemberList(input.members).filter(
    (member) => !me.identifiers.has(member.toLowerCase())
  )
  if (others.length === 0) {
    throw new MicrosoftTeamsOperationError('Add at least one member other than yourself', 400)
  }
  if (input.chatType === 'oneOnOne' && others.length !== 1) {
    throw new MicrosoftTeamsOperationError(
      'A one-on-one chat takes exactly one other member. Use a group chat for more.',
      400
    )
  }
  const topic = input.topic?.trim()
  const body: Record<string, unknown> = {
    chatType: input.chatType,
    members: [me.id, ...others].map(conversationMember),
  }
  if (topic && input.chatType === 'group') body.topic = topic
  const data = await client.json(
    '/chats',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    'Failed to create Teams chat',
    context.signal
  )
  return {
    success: true as const,
    output: {
      chatId: optionalString(data, 'id') ?? '',
      chatType: optionalString(data, 'chatType') ?? input.chatType,
      topic: optionalString(data, 'topic') ?? null,
      webUrl: optionalString(data, 'webUrl') ?? null,
      createdTime: optionalString(data, 'createdDateTime') ?? null,
    },
  }
}

/**
 * Creates a standard or private channel in a team. A private channel is created with the
 * signed-in user as its owner, as Graph's private-channel example does.
 *
 * @see https://learn.microsoft.com/en-us/graph/api/channel-post
 */
export async function createMicrosoftTeamsChannel(
  input: MicrosoftTeamsCreateChannelInput,
  context: MicrosoftTeamsOperationContext
) {
  context.signal?.throwIfAborted()
  const teamId = requiredId(input.teamId, 'Team ID')
  const client = new MicrosoftTeamsClient(input.accessToken)
  const membershipType = input.membershipType ?? 'standard'
  const body: Record<string, unknown> = {
    displayName: input.displayName,
    membershipType,
  }
  const description = input.description?.trim()
  if (description) body.description = description
  if (membershipType === 'private') {
    const me = await getSignedInUser(client, context.signal)
    body.members = [conversationMember(me.id)]
  }
  const data = await client.json(
    `/teams/${encodeURIComponent(teamId)}/channels`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    'Failed to create Teams channel',
    context.signal
  )
  return {
    success: true as const,
    output: {
      teamId,
      channelId: optionalString(data, 'id') ?? '',
      displayName: optionalString(data, 'displayName') ?? input.displayName,
      description: optionalString(data, 'description') ?? null,
      membershipType: optionalString(data, 'membershipType') ?? membershipType,
      webUrl: optionalString(data, 'webUrl') ?? null,
    },
  }
}
