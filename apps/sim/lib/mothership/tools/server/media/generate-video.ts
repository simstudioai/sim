import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import {
  HostedKeyRequiresPaidPlanError,
  mayUseHostedKey,
} from '@/lib/billing/core/hosted-key-access'
import { recordContentUse } from '@/lib/content-use/record'
import { isModelProviderAllowlisted } from '@/lib/core/config/model-providers'
import { FalAccountRefusedError, MAX_MEDIA_BYTES } from '@/lib/media/falai'
import { generateFalVideo } from '@/lib/media/falai-video'
import {
  executeCopilotFileUseCase,
  resolveCopilotWorkspaceFileReference,
} from '@/lib/mothership/application/execute-file-use-case'
import { recordServiceCost } from '@/lib/mothership/billing/service-observer'
import { GenerateVideo } from '@/lib/mothership/generated/tool-catalog-v1'
import {
  assertServerToolNotAborted,
  type BaseServerTool,
  type ServerToolContext,
} from '@/lib/mothership/tools/server/base-tool'
import {
  validateCopilotWorkspaceFileWriteTarget,
  writeCopilotWorkspaceFileByPath,
} from '@/lib/mothership/vfs/resource-writer'
import { isModelVendorAllowed } from '@/lib/permission-groups/model-vendors.server'
import {
  type FalAISpendHold,
  FalAISpendRefusedError,
  holdFalAISpend,
  MOTHERSHIP_FAL_AT_COST_MULTIPLIER,
  releaseFalAISpendHold,
  scheduleFalAICostSettlement,
} from '@/lib/tools/falai-settlement'
import { createWorkspaceFileSecretProvenanceFromRegistry } from '@/lib/uploads/contexts/workspace/file-secret-provenance'
import { fileOperations } from '@/lib/workspace-files/application/operations'
import { readWorkspaceFileContent } from '@/lib/workspace-files/application/read-workspace-file-content'

const logger = createLogger('GenerateVideoTool')

interface GenerateVideoArgs {
  prompt: string
  model?: string
  aspectRatio?: string
  resolution?: string
  duration?: number
  generateAudio?: boolean
  negativePrompt?: string
  promptOptimizer?: boolean
  inputs?: { files?: Array<{ path: string }> }
  outputs?: {
    files?: Array<{ path: string; mode?: 'create' | 'overwrite'; mimeType?: string }>
  }
}

interface GenerateVideoResult {
  success: boolean
  message: string
  /** False when the failure is on the provider account's side, so the same call cannot succeed. */
  retryable?: boolean
  fileId?: string
  fileName?: string
  vfsPath?: string
  downloadUrl?: string
}

export const generateVideoServerTool: BaseServerTool<GenerateVideoArgs, GenerateVideoResult> = {
  name: GenerateVideo.id,

  async execute(
    params: GenerateVideoArgs,
    context?: ServerToolContext
  ): Promise<GenerateVideoResult> {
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
        message: `Video generation is unavailable because this deployment's ALLOWED_MODEL_PROVIDERS does not include falai.`,
      }
    }
    if (
      !(await isModelVendorAllowed('falai', {
        userId: context.userId,
        workspaceId,
        grants: context.userHoldsGrants === true,
      }))
    ) {
      return {
        success: false,
        message: `Video generation is not available under your organization's permission group.`,
      }
    }
    // Generation always draws Sim's own fal key, so only a paid payer past any trial may run it.
    if (!(await mayUseHostedKey(workspaceId, context.billingAttribution, { refuseTrials: true }))) {
      return {
        success: false,
        message: new HostedKeyRequiresPaidPlanError('Video generation', {
          byok: false,
          refuseTrials: true,
        }).message,
      }
    }

    // Released here only for a video fal never charged for; the settlement releases the rest.
    let spendHold: FalAISpendHold | undefined
    try {
      const outputFile = params.outputs?.files?.[0]
      const outputPath = outputFile?.path || 'files/generated-video.mp4'
      const mode = outputFile?.mode ?? 'create'
      await validateCopilotWorkspaceFileWriteTarget(context, {
        workspaceId,
        target: { path: outputPath, mode },
      })

      let imageDataUri: string | undefined
      const refPath = params.inputs?.files?.[0]?.path
      if (refPath) {
        const fileRecord = await resolveCopilotWorkspaceFileReference(
          context,
          fileOperations.readContent,
          {
            workspaceId,
            reference: refPath,
          }
        )

        const { content: buffer } = await executeCopilotFileUseCase(
          context,
          readWorkspaceFileContent,
          {
            fileId: fileRecord.id,
            assertedWorkspaceId: workspaceId,
            maxBytes: MAX_MEDIA_BYTES,
            contentView: 'opaque',
          },
          { fileId: fileRecord.id }
        )
        recordContentUse({ fileIds: [fileRecord.id] })
        const mime = fileRecord.type || 'image/png'
        imageDataUri = `data:${mime};base64,${buffer.toString('base64')}`
      }

      logger.info('Generating video', {
        model: params.model || 'veo-3.1-fast',
        promptLength: params.prompt.length,
        imageToVideo: Boolean(imageDataUri),
      })

      const result = await generateFalVideo({
        prompt: params.prompt,
        model: params.model,
        aspectRatio: params.aspectRatio,
        resolution: params.resolution,
        duration: params.duration,
        generateAudio: params.generateAudio,
        negativePrompt: params.negativePrompt,
        promptOptimizer: params.promptOptimizer,
        imageDataUri,
        signal: context.abortSignal,
        holdCost: async (maxCostDollars) => {
          spendHold = await holdFalAISpend(context.billingAttribution, maxCostDollars, 'This video')
        },
        onCost: async (cost, { envVarName }) => {
          // fal has charged, so only the settlement, which sees that charge billed, releases the
          // hold; one that cannot be scheduled leaves it to expire.
          const heldSpend = spendHold
          spendHold = undefined
          const chargeReceiptId = await recordServiceCost('falai_video', cost.costDollars)
          await scheduleFalAICostSettlement({
            cost,
            envVarName,
            markupMultiplier: MOTHERSHIP_FAL_AT_COST_MULTIPLIER,
            source: 'copilot',
            billingAttribution: context.billingAttribution,
            spendHold: heldSpend,
            chargeReceiptId,
          })
        },
      })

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

      logger.info('Generated video saved', {
        fileId: written.id,
        vfsPath: written.vfsPath,
        size: result.buffer.length,
        model: result.model,
      })

      return {
        success: true,
        message: `Video generated and ${written.mode === 'overwrite' ? 'updated' : 'saved'} at "${written.vfsPath}" (${result.buffer.length} bytes, model ${result.model})`,
        fileId: written.id,
        fileName: written.name,
        vfsPath: written.vfsPath,
        downloadUrl: written.downloadUrl,
      }
    } catch (error) {
      if (error instanceof FalAccountRefusedError) {
        return { success: false, retryable: false, message: error.message }
      }
      if (error instanceof FalAISpendRefusedError) {
        return {
          success: false,
          message: error.message,
          ...(error.retryable ? {} : { retryable: false }),
        }
      }
      const msg = getErrorMessage(error, 'Unknown error')
      logger.error('Video generation failed', { error: msg })
      return { success: false, message: `Failed to generate video: ${msg}` }
    } finally {
      if (spendHold) await releaseFalAISpendHold(spendHold)
    }
  },
}
