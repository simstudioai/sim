import type { Principal } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { v2ReadFileTextContract, v2ReadFileTextQuerySchema } from '@/lib/api/contracts/v2/files'
import { ContentRefusedError } from '@/lib/core/application'
import { readOriginalKnowledgeDocument } from '@/lib/knowledge/application/read-original-document'
import { enginePrincipal } from '@/lib/mothership/agent-cli/engine-principal'
import {
  fileReadFailure,
  readFileVisual,
  workspaceChatUploadRead,
} from '@/lib/mothership/agent-cli/engines/file-view'
import {
  observeMedia,
  understandableMediaKind,
  withMediaReason,
} from '@/lib/mothership/agent-cli/engines/observe-media'
import {
  isDefaultVisualMediaType,
  observePrivateFile,
  presentObservedMedia,
} from '@/lib/mothership/agent-cli/engines/observe-private-file'
import {
  isScratchReference,
  readScratchFile,
} from '@/lib/mothership/agent-cli/engines/scratch-file-read'
import {
  type AgentCliEngine,
  type AgentCliRuntime,
  agentCliFail,
  agentCliOk,
} from '@/lib/mothership/agent-cli/types'
import {
  readChatAttachment,
  readWorkspaceFileOrChatUpload,
} from '@/lib/mothership/chat/application/read-attachment'
import {
  type WorkspaceFileRecord,
  workspaceFileVfsPath,
} from '@/lib/uploads/contexts/workspace/file-manager'
import { observedMediaType } from '@/lib/uploads/utils/file'
import { fileOperations } from '@/lib/workspace-files/application/operations'
import { readWorkspaceFileArtifact } from '@/lib/workspace-files/application/read-workspace-file-artifact'
import { resolveWorkspaceFileReference } from '@/lib/workspace-files/application/resolve-workspace-file-reference'
import { workspaceFileTextFormat } from '@/lib/workspace-files/text-format'

const logger = createLogger('FileRead')

/** One agent read selects the usable representation after canonical authorization. */
export const fileReadCommand: AgentCliEngine = {
  openReadResources: true,
  async execute(positionals, runtime, flags) {
    const reference = positionals[0]
    if (!reference)
      return agentCliFail(
        'files read requires a workspace file reference or absolute sandbox path.'
      )
    const { principal } = runtime
    if (!principal) return agentCliFail('Workspace authentication is unavailable. Retry the read.')
    for (const key of ['max-bytes', 'offset', 'limit']) {
      if (flags[key] === true) return agentCliFail(`--${key} requires a value.`)
    }
    if (flags.render !== undefined && flags.render !== true)
      return agentCliFail('--render is a flag without a value.')
    if (flags.pages !== undefined && (typeof flags.pages !== 'string' || !flags.pages.trim()))
      return agentCliFail('--pages requires a page number or range.')
    const textRange = flags.offset !== undefined || flags.limit !== undefined
    const visual = flags.render !== undefined || flags.pages !== undefined
    if (textRange && visual)
      return agentCliFail('Use text line ranges or visual page options in one read, not both.')
    const query = v2ReadFileTextQuerySchema.safeParse({
      workspaceId: runtime.workspaceId,
      ...(flags['max-bytes'] !== undefined ? { maxBytes: flags['max-bytes'] } : {}),
      ...(flags.offset !== undefined ? { offset: flags.offset } : {}),
      ...(flags.limit !== undefined ? { limit: flags.limit } : {}),
    })
    if (!query.success)
      return agentCliFail(query.error.issues.map((issue) => issue.message).join('; '))
    runtime.signal?.throwIfAborted()
    try {
      if (reference.startsWith('knowledge/')) {
        const match = /^knowledge\/([^/]+)\/([^/]+)$/.exec(reference)
        if (!match) return agentCliFail('Use knowledge/<knowledgeBaseId>/<documentId>.')
        const principal = enginePrincipal(runtime, readOriginalKnowledgeDocument)
        if (!principal) return agentCliFail('Knowledge authentication is unavailable.')
        const { buffer, hasRecordedSecrets, ...metadata } =
          await readOriginalKnowledgeDocument.execute({
            principal,
            input: {
              knowledgeBaseId: match[1],
              documentId: match[2],
              assertedWorkspaceId: runtime.workspaceId,
              maxBytes: query.data.maxBytes,
              signal: runtime.signal,
            },
          })
        if (!buffer)
          return agentCliOk(
            JSON.stringify({
              ...metadata,
              path: reference,
              representation: 'unavailable',
              note: 'No stored original is available. Index readiness is independent of original availability.',
            })
          )
        return await observePrivateFile(
          {
            buffer,
            ...metadata,
            knowledge: metadata,
            path: reference,
            source: 'knowledge',
            hasRecordedSecrets,
          },
          flags,
          query.data,
          runtime
        )
      }
      if (isScratchReference(reference))
        return await readScratchFile(reference, runtime, flags, query.data)
      if (
        runtime.chatOrganizationId &&
        runtime.chatId &&
        runtime.chatPrincipal &&
        reference.startsWith('uploads/')
      ) {
        const attachment = await readChatAttachment.execute({
          principal: runtime.chatPrincipal,
          input: {
            chatId: runtime.chatId,
            reference,
            maxBytes: query.data.maxBytes,
            signal: runtime.signal,
          },
        })
        /** An organization chat's attachment uses no workspace's BYOK key; only the chat's payer. */
        return observePrivateFile(
          { ...attachment, path: reference, source: 'upload' },
          flags,
          query.data,
          { billingAttribution: runtime.billingAttribution, signal: runtime.signal }
        )
      }
      const resolved = await readWorkspaceFileOrChatUpload(
        () =>
          resolveWorkspaceFileReference({
            principal,
            operation: fileOperations.readContent,
            workspaceId: runtime.workspaceId,
            reference,
            ...(runtime.chatId !== undefined ? { chatId: runtime.chatId } : {}),
          }),
        workspaceChatUploadRead(runtime, reference, query.data.maxBytes)
      )
      if (resolved.attachment)
        return observePrivateFile(
          { ...resolved.attachment, path: reference, source: 'upload' },
          flags,
          query.data,
          runtime.signal
        )
      const { file } = resolved
      runtime.signal?.throwIfAborted()
      const type = observedMediaType(file.type, file.name)
      if (visual || (!textRange && isDefaultVisualMediaType(type))) {
        const { metadata, ...result } = await readFileVisual(
          file.id,
          runtime,
          flags,
          query.data.maxBytes
        )
        return {
          ...result,
          stdout: JSON.stringify({ ...metadata, representation: 'visual' }),
        }
      }
      if (workspaceFileTextFormat(file)) {
        const path = v2ReadFileTextContract.path.replace('[fileId]', encodeURIComponent(file.id))
        const params: Record<string, string> = { workspaceId: runtime.workspaceId }
        for (const key of ['maxBytes', 'offset', 'limit'] as const) {
          const value = query.data[key]
          if (value !== undefined) params[key] = String(value)
        }
        /** The embedded transport imports revision-bound secret provenance before exposing text. */
        const { data } = v2ReadFileTextContract.response.schema.parse(
          await runtime.client.request(path, { query: params })
        )
        runtime.signal?.throwIfAborted()
        return agentCliOk(JSON.stringify({ ...data, representation: 'text' }))
      }
      if (textRange)
        return agentCliFail(
          'This file has no text decoder. Omit the line range to read its available representation.'
        )
      const resources = [
        {
          op: 'upsert' as const,
          readOnly: true as const,
          resource: { type: 'file' as const, id: file.id, title: file.name },
        },
      ]
      const metadata = {
        fileId: file.id,
        name: file.name,
        path: workspaceFileVfsPath(file),
        type: file.type,
      }
      const mediaKind = understandableMediaKind(type)
      const principal = runtime.principal
      const media = mediaKind
        ? await observeMedia(
            {
              size: file.size,
              type,
              load: () => loadWorkspaceMedia(principal, file, runtime),
              maxBytes: query.data.maxBytes,
            },
            mediaKind,
            runtime
          )
        : null
      if (media?.ok) {
        return { ...presentObservedMedia(metadata, file.size, media), resources }
      }
      return {
        ...agentCliOk(
          JSON.stringify({
            ...metadata,
            representation: 'binary',
            bytes: file.size,
            contentAvailable: false,
            note: withMediaReason(
              media,
              'Content was not inspected: this file has no model-readable decoder. Mount its path using run_code inputs.files[].path to process the original bytes.'
            ),
          })
        ),
        resources,
      }
    } catch (error) {
      return fileReadFailure(error)
    }
  },
}

/**
 * A workspace audio or video file's bytes, through the same opaque admission as a visual read.
 * `null` when they may not leave for a provider or cannot be read: the read stays binary, as it
 * was before media could be observed.
 */
async function loadWorkspaceMedia(
  principal: Principal,
  file: WorkspaceFileRecord,
  runtime: AgentCliRuntime
): Promise<Buffer | null> {
  try {
    const { buffer } = await readWorkspaceFileArtifact.execute({
      principal,
      input: {
        workspaceId: runtime.workspaceId,
        reference: file.id,
        maxBytes: file.size,
        ...(runtime.chatId !== undefined ? { chatId: runtime.chatId } : {}),
      },
    })
    return buffer
  } catch (error) {
    runtime.signal?.throwIfAborted()
    if (!(error instanceof ContentRefusedError)) {
      logger.warn('Workspace media could not be loaded for observation', {
        fileId: file.id,
        error: getErrorMessage(error),
      })
    }
    return null
  }
}
