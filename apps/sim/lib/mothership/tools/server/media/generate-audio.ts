import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import {
  HostedKeyRequiresPaidPlanError,
  mayUseHostedKey,
} from '@/lib/billing/core/hosted-key-access'
import { recordContentUse } from '@/lib/content-use/record'
import { isModelProviderAllowlisted } from '@/lib/core/config/model-providers'
import { FalAccountRefusedError, MAX_MEDIA_BYTES } from '@/lib/media/falai'
import { type AudioType, generateFalAudio } from '@/lib/media/falai-audio'
import {
  executeCopilotFileUseCase,
  resolveCopilotWorkspaceFileReference,
} from '@/lib/mothership/application/execute-file-use-case'
import { recordServiceCost } from '@/lib/mothership/billing/service-observer'
import { GenerateAudio } from '@/lib/mothership/generated/tool-catalog-v1'
import {
  assertServerToolNotAborted,
  type BaseServerTool,
  type ServerToolContext,
} from '@/lib/mothership/tools/server/base-tool'
import {
  validateCopilotWorkspaceFileWriteTarget,
  writeCopilotWorkspaceFileByPath,
} from '@/lib/mothership/vfs/resource-writer'
import { turnSubject } from '@/lib/permission-groups/governed-subject'
import { isModelVendorAllowed } from '@/lib/permission-groups/model-vendors.server'
import {
  MOTHERSHIP_FAL_AT_COST_MULTIPLIER,
  scheduleFalAICostSettlement,
} from '@/lib/tools/falai-settlement'
import { createWorkspaceFileSecretProvenanceFromRegistry } from '@/lib/uploads/contexts/workspace/file-secret-provenance'
import { fileOperations } from '@/lib/workspace-files/application/operations'
import { readWorkspaceFileContent } from '@/lib/workspace-files/application/read-workspace-file-content'

const logger = createLogger('GenerateAudioTool')

const VALID_TYPES: AudioType[] = ['speech', 'music', 'sfx']

interface GenerateAudioArgs {
  prompt: string
  type?: string
  model?: string
  voice?: string
  duration?: number
  /** For music: explicit lyrics for a vocal track. */
  lyrics?: string
  /** For music: true = instrumental (default), false = vocal track. */
  instrumental?: boolean
  /** Optional reference voice sample (workspace audio file) for zero-shot voice cloning. */
  inputs?: { files?: Array<{ path: string }> }
  outputs?: {
    files?: Array<{ path: string; mode?: 'create' | 'overwrite'; mimeType?: string }>
  }
}

interface GenerateAudioResult {
  success: boolean
  message: string
  /** False when the failure is on the provider account's side, so the same call cannot succeed. */
  retryable?: boolean
  fileId?: string
  fileName?: string
  vfsPath?: string
  downloadUrl?: string
}

function audioExtFromContentType(contentType: string): string {
  if (contentType.includes('wav')) return 'wav'
  if (contentType.includes('mp4') || contentType.includes('m4a')) return 'm4a'
  if (contentType.includes('ogg')) return 'ogg'
  if (contentType.includes('flac')) return 'flac'
  if (contentType.includes('aac')) return 'aac'
  if (contentType.includes('opus')) return 'opus'
  return 'mp3'
}

export const generateAudioServerTool: BaseServerTool<GenerateAudioArgs, GenerateAudioResult> = {
  name: GenerateAudio.id,

  async execute(
    params: GenerateAudioArgs,
    context?: ServerToolContext
  ): Promise<GenerateAudioResult> {
    if (!context?.userId) {
      throw new Error('Authentication required')
    }
    const workspaceId = context.workspaceId
    if (!workspaceId) {
      return { success: false, message: 'Workspace ID is required' }
    }
    if (!params.prompt) {
      return { success: false, message: 'prompt is required' }
    }
    if (!isModelProviderAllowlisted('falai')) {
      return {
        success: false,
        message: `Audio generation is unavailable because this deployment's ALLOWED_MODEL_PROVIDERS does not include falai.`,
      }
    }
    if (
      !(await isModelVendorAllowed('falai', {
        subject: turnSubject(context),
        workspaceId,
      }))
    ) {
      return {
        success: false,
        message: `Audio generation is not available under your organization's permission group.`,
      }
    }
    // Generation always draws Sim's own fal key, so only a paid payer past any trial may run it.
    if (!(await mayUseHostedKey(workspaceId, context.billingAttribution, { refuseTrials: true }))) {
      return {
        success: false,
        message: new HostedKeyRequiresPaidPlanError('Audio generation', {
          byok: false,
          refuseTrials: true,
        }).message,
      }
    }

    const type = (params.type || 'speech') as AudioType
    if (!VALID_TYPES.includes(type)) {
      return {
        success: false,
        message: `Invalid type "${params.type}". Must be one of: ${VALID_TYPES.join(', ')}`,
      }
    }

    try {
      const outputFile = params.outputs?.files?.[0]
      if (outputFile?.path) {
        await validateCopilotWorkspaceFileWriteTarget(context, {
          workspaceId,
          target: { path: outputFile.path, mode: outputFile.mode ?? 'create' },
        })
      }

      // Voice cloning: a reference sample clones that voice into the generated speech.
      let voiceSampleDataUri: string | undefined
      const samplePath = params.inputs?.files?.[0]?.path
      if (samplePath) {
        const sample = await resolveCopilotWorkspaceFileReference(
          context,
          fileOperations.readContent,
          {
            workspaceId,
            reference: samplePath,
          }
        )

        const { content: sampleBuffer } = await executeCopilotFileUseCase(
          context,
          readWorkspaceFileContent,
          {
            fileId: sample.id,
            assertedWorkspaceId: workspaceId,
            maxBytes: MAX_MEDIA_BYTES,
            contentView: 'opaque',
          },
          { fileId: sample.id }
        )
        recordContentUse({ fileIds: [sample.id] })
        const sampleMime = sample.type || 'audio/mpeg'
        voiceSampleDataUri = `data:${sampleMime};base64,${sampleBuffer.toString('base64')}`
      }

      logger.info('Generating audio', {
        type,
        model: params.model,
        promptLength: params.prompt.length,
        voiceClone: Boolean(voiceSampleDataUri),
      })

      const result = await generateFalAudio({
        prompt: params.prompt,
        type,
        model: params.model,
        voice: params.voice,
        duration: params.duration,
        lyrics: params.lyrics,
        instrumental: params.instrumental,
        voiceSampleDataUri,
        signal: context.abortSignal,
        onCost: async (cost, { envVarName }) => {
          await recordServiceCost('falai_audio', cost.costDollars)
          await scheduleFalAICostSettlement({
            cost,
            envVarName,
            markupMultiplier: MOTHERSHIP_FAL_AT_COST_MULTIPLIER,
            source: 'copilot',
            billingAttribution: context.billingAttribution,
          })
        },
      })

      const ext = audioExtFromContentType(result.contentType)
      const outputPath = outputFile?.path || `files/generated-audio.${ext}`
      const mode = outputFile?.mode ?? 'create'

      assertServerToolNotAborted(context)
      // The prompt is the only secret-bearing input; recording its provenance
      // keeps the written file model-readable (see generate-image).
      const promptProvenance = await createWorkspaceFileSecretProvenanceFromRegistry(
        context.resolvedSecretTraceRegistry,
        params.prompt,
        { userId: context.userId, workspaceId }
      )
      const written = await writeCopilotWorkspaceFileByPath(context, {
        workspaceId,
        target: { path: outputPath, mode, mimeType: outputFile?.mimeType },
        buffer: result.buffer,
        inferredMimeType: result.contentType,
        secretProvenance: promptProvenance.safe
          ? promptProvenance.provenance
          : { status: 'unknown' },
      })

      logger.info('Generated audio saved', {
        fileId: written.id,
        vfsPath: written.vfsPath,
        size: result.buffer.length,
        type,
        model: result.model,
      })

      return {
        success: true,
        message: `${type === 'speech' ? 'Speech' : type === 'music' ? 'Music' : 'Sound effect'} generated and ${written.mode === 'overwrite' ? 'updated' : 'saved'} at "${written.vfsPath}" (${result.buffer.length} bytes, model ${result.model})`,
        fileId: written.id,
        fileName: written.name,
        vfsPath: written.vfsPath,
        downloadUrl: written.downloadUrl,
      }
    } catch (error) {
      if (error instanceof FalAccountRefusedError) {
        return { success: false, retryable: false, message: error.message }
      }
      const msg = getErrorMessage(error, 'Unknown error')
      logger.error('Audio generation failed', { error: msg })
      return { success: false, message: `Failed to generate audio: ${msg}` }
    }
  },
}
