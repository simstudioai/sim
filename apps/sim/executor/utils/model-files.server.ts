import { createLogger } from '@sim/logger'
import { isPlainRecord } from '@sim/utils/object'
import { NonRetryableExecutionError } from '@/lib/execution/non-retryable-error'
import { resolveExecutorFileMaterializationContext } from '@/lib/internal/file/materialization-context'
import { createToolFileReader } from '@/lib/internal/principals/tool-file-reader'
import { importWorkspaceFileSecretProvenanceForModelView } from '@/lib/uploads/contexts/workspace/file-secret-provenance'
import {
  getFileExtension,
  processFilesToUserFiles,
  type RawFileInput,
  tryInferContextFromKey,
} from '@/lib/uploads/utils/file'
import { hydrateUserFilesWithBase64 } from '@/lib/uploads/utils/user-file-base64.server'
import { normalizeFileInput } from '@/blocks/utils'
import type { ExecutionContext, UserFile } from '@/executor/types'
import { findUnreadableAttachment, inferAttachmentMimeType } from '@/providers/attachments'
import {
  describeOversizedEvaluationFiles,
  MAX_EVALUATION_FILE_BYTES,
  toDecodedSize,
} from '@/providers/evaluation/files'
import { getModelInputs } from '@/providers/models'

const logger = createLogger('ModelFiles')

/**
 * Reads files' bytes for a model request, as the run may read them. A file built from other
 * workspace files brings those files' secret provenance into the run's registry, and comes back
 * `null` when it holds a secret the model may not see. A file the run cannot read, or one over
 * `maxBytes`, comes back without `base64`. `maxSourceBytes` also stops the download itself there.
 */
export async function hydrateFilesForModel(
  ctx: ExecutionContext,
  files: UserFile[],
  { maxBytes, maxSourceBytes }: { maxBytes: number; maxSourceBytes?: number }
): Promise<Array<UserFile | null>> {
  const withheld = new Set<string>()
  const groups = new Map<boolean, Array<{ file: UserFile; index: number }>>()
  files.forEach((file, index) => {
    const workspaceFile =
      ctx.principal?.kind === 'system' && tryInferContextFromKey(file.key) === 'workspace'
    const group = groups.get(workspaceFile) ?? []
    group.push({ file, index })
    groups.set(workspaceFile, group)
  })
  const hydratedFiles = [...files]
  await Promise.all(
    [...groups.values()].map(async (group) => {
      const hydrated = await hydrateUserFilesWithBase64(
        group.map(({ file }) => file),
        {
          ...(await resolveExecutorFileMaterializationContext(ctx, group[0].file)),
          reader: createToolFileReader(ctx),
          logger,
          maxBytes,
          maxSourceBytes,
          onServableFileContributors: async (file, contributors) => {
            if (!ctx.workspaceId) return
            for (const identity of contributors) {
              const safe = await importWorkspaceFileSecretProvenanceForModelView({
                workspaceId: ctx.workspaceId,
                identity,
                registry: ctx.resolvedSecretTraceRegistry,
                view: 'opaque',
                ...(ctx.userId ? { actorUserId: ctx.userId } : {}),
              })
              if (!safe) {
                withheld.add(`${file.key}:${file.id}`)
                return
              }
            }
          },
        }
      )
      group.forEach(({ index }, fileIndex) => {
        hydratedFiles[index] = hydrated[fileIndex]
      })
    })
  )
  return hydratedFiles.map((file) => (withheld.has(`${file.key}:${file.id}`) ? null : file))
}

/**
 * The name a decision file is read, reported and sent under: its placeholder when a secret
 * resolved into the name, keeping the real extension, since storage renders a generated document
 * by its extension. The extension alone says no more than the file's type does.
 */
function placeholderName(realName: unknown, projectedEntry: unknown): string | undefined {
  const real = typeof realName === 'string' ? realName : undefined
  if (!isPlainRecord(projectedEntry) || typeof projectedEntry.name !== 'string') return real
  const placeholder = projectedEntry.name
  if (real === undefined || placeholder === real) return placeholder
  const extension = getFileExtension(real)
  return extension && getFileExtension(placeholder) !== extension
    ? `${placeholder}.${extension}`
    : placeholder
}

/**
 * Reads a decision model's Files input into files carrying their bytes. Bytes always come from
 * Sim storage, read as the run may read them: inline `base64` on the input is dropped. Fails,
 * rather than leaving a file out, when one cannot be read or verified, because an answer about
 * part of the evidence reads as an answer about all of it. A model that reads no files ignores
 * the input, which its block hides but keeps from a model chosen before.
 *
 * `projectedInput` is the same input with secret-resolved file names replaced by placeholders.
 * Errors and the returned files use those names, with each file's type read from its real name,
 * so a placeholder never makes a readable file look unsupported.
 */
export async function prepareEvaluationFiles(
  ctx: ExecutionContext,
  input: unknown,
  model: string,
  projectedInput: unknown = input
): Promise<UserFile[] | undefined> {
  if (getModelInputs(model).length === 0) return undefined
  const raw = normalizeFileInput(input)
  if (!raw) {
    // A reference that resolved to text, such as a URL, is not a file and must not vanish.
    if (typeof input === 'string' && !['', '[]'].includes(input.trim())) {
      throw new NonRetryableExecutionError('Files must be file objects from an upload or a block')
    }
    return undefined
  }
  const projected = normalizeFileInput(projectedInput) ?? []
  const requestId = ctx.executionId || ctx.workflowId || 'evaluation-files'
  // Files are read by key under their own type, so only the type a model reads needs the real
  // name; everything logged, thrown or sent carries the placeholder.
  const files = (raw as RawFileInput[]).map((entry, index) => {
    if (!isPlainRecord(entry)) {
      throw new NonRetryableExecutionError('Files must be file objects from an upload or a block')
    }
    const name = placeholderName(entry.name, projected[index])
    const [file] = processFilesToUserFiles(
      [{ ...entry, ...(name === undefined ? {} : { name }) }],
      requestId,
      logger
    )
    if (!file) {
      throw new NonRetryableExecutionError(
        `File "${name ?? 'a file'}" is not stored in Sim, so a decision model cannot read it`
      )
    }
    const type = inferAttachmentMimeType({
      name: typeof entry.name === 'string' ? entry.name : file.name,
      type: file.type,
    })
    return { file: { ...file, base64: undefined }, type }
  })

  const unreadable = findUnreadableAttachment(
    model,
    files.map(({ file, type }) => ({ name: file.name, type }))
  )
  if (unreadable) throw new NonRetryableExecutionError(unreadable)
  const declaredOversize = describeOversizedEvaluationFiles(
    files.map(({ file: { name, size } }) => ({ name, bytes: Number.isFinite(size) ? size : 0 }))
  )
  if (declaredOversize) throw new NonRetryableExecutionError(declaredOversize)

  // One file at a time, each capped at what is left of the limit, so a wrong declared size never
  // reads past it.
  const hydrated: UserFile[] = []
  let readBytes = 0
  for (const { file, type } of files) {
    // The download stops at the limit too, so a generated document whose source is larger is refused.
    const remaining = MAX_EVALUATION_FILE_BYTES - readBytes
    const [read] = await hydrateFilesForModel(ctx, [file], {
      maxBytes: remaining,
      maxSourceBytes: remaining,
    })
    if (read === null) {
      throw new NonRetryableExecutionError(
        `File "${file.name}" could not be verified for model use`
      )
    }
    if (!read.base64) {
      throw new NonRetryableExecutionError(
        `File "${file.name}" could not be read. It may no longer be accessible, or take the files past the ${MAX_EVALUATION_FILE_BYTES / (1024 * 1024)}MB limit for decision models.`
      )
    }
    readBytes += toDecodedSize(read).bytes
    hydrated.push({ ...read, type })
  }
  return hydrated
}
