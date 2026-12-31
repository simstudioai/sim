import {
  MAX_ISOLATED_VM_BROKER_RESULT_JSON_CHARS,
  MAX_SANDBOX_IMAGE_DATA_URI_CHARS,
} from '@/lib/execution/isolated-vm-limits'
import type { SandboxBroker } from '@/lib/execution/sandbox/types'
import { readWorkspaceFileContent } from '@/lib/workspace-files/application/read-workspace-file-content'

interface WorkspaceFileArgs {
  fileId: string
}

interface WorkspaceFileResult {
  dataUri: string
}

/**
 * Host-side broker that resolves a workspace file id into a base64 data URI.
 *
 * Exposed to isolate code through `__brokers.workspaceFile(fileId)` and wrapped
 * by the task bootstrap as `getFileBase64(fileId)`. Every read is authorized as `ctx.filePrincipal`,
 * so a task running for nobody reads no workspace file.
 */
export const workspaceFileBroker: SandboxBroker<WorkspaceFileArgs, WorkspaceFileResult> = {
  name: 'workspaceFile',
  async handle(ctx, args) {
    if (!args || typeof args.fileId !== 'string' || args.fileId.length === 0) {
      throw new Error('workspaceFile broker requires a non-empty fileId')
    }
    if (ctx.resolvePreparedFile) {
      const file = ctx.resolvePreparedFile(args.fileId)
      const prefix = `data:${file.contentType};base64,`
      const encodedLength = 4 * Math.ceil(file.content.length / 3)
      if (
        prefix.length + encodedLength > MAX_SANDBOX_IMAGE_DATA_URI_CHARS ||
        JSON.stringify({ dataUri: prefix }).length + encodedLength >
          MAX_ISOLATED_VM_BROKER_RESULT_JSON_CHARS
      ) {
        throw new Error('Prepared file exceeds the document broker byte limit')
      }
      return { dataUri: `${prefix}${file.content.toString('base64')}` }
    }
    if (!ctx.workspaceId) {
      throw new Error('workspaceFile broker requires a workspaceId')
    }
    if (!ctx.filePrincipal) {
      throw new Error('workspaceFile broker requires an authorized workspace file principal')
    }
    const { file: record, content } = await readWorkspaceFileContent.execute({
      principal: ctx.filePrincipal,
      input: {
        fileId: args.fileId,
        assertedWorkspaceId: ctx.workspaceId,
        maxBytes:
          Math.floor(
            Math.min(MAX_SANDBOX_IMAGE_DATA_URI_CHARS, MAX_ISOLATED_VM_BROKER_RESULT_JSON_CHARS) / 4
          ) * 3,
      },
    })

    const mime = record.type || 'image/png'
    const dataUriPrefix = `data:${mime};base64,`
    const envelopeChars = JSON.stringify({ dataUri: dataUriPrefix }).length
    const availableBase64Chars = Math.max(
      0,
      Math.min(
        MAX_SANDBOX_IMAGE_DATA_URI_CHARS - dataUriPrefix.length,
        MAX_ISOLATED_VM_BROKER_RESULT_JSON_CHARS - envelopeChars
      )
    )
    const maxBytes = Math.floor(availableBase64Chars / 4) * 3
    if (content.length > maxBytes)
      throw new Error('Workspace file exceeds the sandbox image byte limit')
    ctx.onWorkspaceFileAccess?.({
      fileId: record.id,
      key: record.key,
      context: record.storageContext ?? 'workspace',
      contentUpdatedAt: record.contentUpdatedAt ?? record.updatedAt,
    })
    return { dataUri: `${dataUriPrefix}${content.toString('base64')}` }
  },
}
