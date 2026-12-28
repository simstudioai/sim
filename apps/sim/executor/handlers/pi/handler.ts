/**
 * Executor handler for the Pi Coding Agent block. Resolves the model key,
 * skills, and memory, selects a backend by `mode`, and runs it — streaming the
 * agent's text to the client when the block is selected for streaming output,
 * otherwise returning a plain block output. Create PR optionally composes the
 * internal Babysit continuation in its backend.
 */

import { createLogger } from '@sim/logger'
import { projectResolvedModelInput } from '@/lib/execution/model-input-provenance'
import type { SandboxCostSink } from '@/lib/execution/remote-sandbox/types'
import {
  assertPermissionsAllowed,
  IntegrationNotAllowedError,
  ToolNotAllowedError,
  validateModelProvider,
} from '@/lib/permission-groups/permission-check'
import { getBlockTypesByToolName } from '@/blocks/registry'
import type { BlockOutput } from '@/blocks/types'
import { parseOptionalNumberInput } from '@/blocks/utils'
import { BlockType } from '@/executor/constants'
import { runCloudBranchPi, runCloudPi } from '@/executor/handlers/pi/cloud/authoring/backend'
import { runCloudPlanPi } from '@/executor/handlers/pi/cloud/plan/backend'
import { runCloudReviewPi } from '@/executor/handlers/pi/cloud/review/backend'
import type {
  PiBackendRun,
  PiCloudBranchRunParams,
  PiCloudPlanRunParams,
  PiCloudReviewRunParams,
  PiCloudRunParams,
  PiLocalRunParams,
  PiPullRequestState,
  PiRunParams,
  PiRunResult,
  PiSearchConfig,
} from '@/executor/handlers/pi/core/backend'
import {
  appendPiMemory,
  loadPiMemory,
  type PiMemoryConfig,
  resolvePiSkills,
} from '@/executor/handlers/pi/core/context'
import type { PiRunTotals } from '@/executor/handlers/pi/core/events'
import { streamTextForEvent } from '@/executor/handlers/pi/core/events'
import {
  computePiCost,
  parsePiSearchProvider,
  PI_SEARCH_PROVIDERS,
  resolvePiModelKey,
  resolvePiSearchKey,
} from '@/executor/handlers/pi/core/keys'
import { runLocalPi } from '@/executor/handlers/pi/local/backend'
import { buildSimToolSpecs } from '@/executor/handlers/pi/local/sim-tools'
import { buildPiSearchToolSpec } from '@/executor/handlers/pi/search/tool'
import type {
  BlockHandler,
  ExecutionContext,
  NormalizedBlockOutput,
  StreamingExecution,
} from '@/executor/types'
import { noticeDeprecatedModel } from '@/executor/utils/deprecated-model-notice'
import { attachTrustedExecutionCost } from '@/executor/utils/errors'
import { refuseResolvedSecretProjection } from '@/executor/utils/resolved-secret-projection-refusal'
import type { ModelCost } from '@/providers/cost-policy'
import { requirePiDefaultModel } from '@/providers/deployment-default-model'
import { isPiSupportedProvider, resolvePiModelId } from '@/providers/pi-providers'
import { getPiModelSuccessor } from '@/providers/pi-successor'
import { getProviderFromModel } from '@/providers/utils'
import type { SerializedBlock } from '@/serializer/types'

const logger = createLogger('PiBlockHandler')
const REVIEW_EVENTS = ['COMMENT', 'REQUEST_CHANGES'] as const
const MAX_REVIEW_MENTIONS = 10
const MAX_REVIEW_MENTION_LENGTH = 200
const MAX_REVIEW_MENTIONS_INPUT_LENGTH = 2_000

type PiCloudMode = Exclude<PiRunParams['mode'], 'local'>

/**
 * The GitHub tools each cloud mode may call. The cloud backends call them with no
 * execution context, so `executeTool` judges none of them: the handler checks
 * them all before the run starts (SIM-1786).
 */
const PI_CLOUD_GITHUB_TOOL_IDS: Record<PiCloudMode, readonly string[]> = {
  cloud: ['github_create_pr'],
  cloud_branch: [
    'github_list_prs_v2',
    'github_pr_v2',
    'github_update_pr',
    'github_repo_info_v2',
    'github_create_pr',
  ],
  cloud_plan: [],
  cloud_review: ['github_pr_v2', 'github_create_pr_review_v2'],
}

/** The GitHub tools Babysit Mode may call after Create PR or Update PR. */
const PI_BABYSIT_GITHUB_TOOL_IDS = [
  'github_pr_v2',
  'github_list_review_threads',
  'github_status_check_rollup',
  'github_job_logs',
  'github_reply_review_thread',
  'github_resolve_review_thread',
  'github_issue_comment_v2',
  'github_list_issue_comments_v2',
] as const

const PI_CLOUD_MODE_LABELS: Record<PiCloudMode, string> = {
  cloud: 'Create PR',
  cloud_branch: 'Update PR',
  cloud_plan: 'Plan',
  cloud_review: 'Review Code',
}

function asOptString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

function asRawString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function isReviewEvent(value: string): value is PiCloudReviewRunParams['reviewEvent'] {
  return REVIEW_EVENTS.some((event) => event === value)
}

/**
 * Reads a `switch` subblock, tolerating the string form.
 *
 * A switch reaches a handler as `'true'`/`'false'` when its value arrived through
 * a variable reference, an API trigger payload, or a legacy serialized workflow —
 * `wait/handler` coerces the same way. Both polarities need it: a strict `=== true`
 * silently disables an enabled toggle, and a strict `!== false` silently enables a
 * disabled one.
 */
function isSwitchEnabled(value: unknown, defaultValue = false): boolean {
  if (value === true || value === 'true') return true
  if (value === false || value === 'false') return false
  return defaultValue
}

function isPullRequestState(value: string): value is PiPullRequestState {
  return value === 'preserve' || value === 'draft' || value === 'ready'
}

function parsePiMode(value: unknown): PiRunParams['mode'] {
  if (value === 'babysit') {
    throw new Error(
      'Standalone Babysit mode was removed. Use Create PR or Update PR with Babysit Mode enabled.'
    )
  }
  if (
    value === 'cloud' ||
    value === 'cloud_branch' ||
    value === 'cloud_plan' ||
    value === 'cloud_review' ||
    value === 'local'
  ) {
    return value
  }
  throw new Error(`Invalid Pi mode: ${String(value)}`)
}

/** Parses the bounded, comma-separated issue comments used to request re-review. */
export function parsePiReviewMentions(value: unknown): string[] {
  if (value === undefined || value === null || value === '') return []
  if (typeof value !== 'string') {
    throw new Error('Invalid reviewMentions: expected a comma-separated string.')
  }
  if (value.length > MAX_REVIEW_MENTIONS_INPUT_LENGTH) {
    throw new Error(
      `reviewMentions must be at most ${MAX_REVIEW_MENTIONS_INPUT_LENGTH} characters.`
    )
  }

  const mentions = value
    .split(',')
    .map((mention) => mention.trim())
    .filter(Boolean)
  if (mentions.length > MAX_REVIEW_MENTIONS) {
    throw new Error(`reviewMentions may contain at most ${MAX_REVIEW_MENTIONS} entries.`)
  }
  const tooLong = mentions.find((mention) => mention.length > MAX_REVIEW_MENTION_LENGTH)
  if (tooLong) {
    throw new Error(
      `Each reviewMentions entry must be at most ${MAX_REVIEW_MENTION_LENGTH} characters.`
    )
  }
  // Every entry becomes its own issue comment, re-posted after each pushed round, so a
  // stray comma in prose ("@cursor review this, focusing on auth") would otherwise leave
  // "focusing on auth" on the pull request once per round. Requiring a mention shape
  // turns that into a setup error before anything is posted.
  const notAMention = mentions.find((mention) => !mention.startsWith('@'))
  if (notAMention) {
    throw new Error(
      `Each reviewMentions entry must start with "@" — got "${notAMention}". Separate reviewers with commas, and avoid commas inside a single mention.`
    )
  }
  return mentions
}

/**
 * What a Pi block charges: its model tokens plus the Sim-paid sandbox compute.
 *
 * Sandbox cost rides in `toolCost` so it survives a BYOK run — the model side is
 * zero by definition there, and the ledger bills a model row on `total > 0`.
 * Folding it in is what makes a BYOK Pi session bill for the provider time it
 * actually consumed instead of nothing at all.
 *
 * Shared with the failure path deliberately: an agent that ran and then reported
 * an error consumed exactly the same tokens and sandbox seconds as one that
 * succeeded, so both have to arrive at the same number.
 */
function buildPiCost(
  model: string,
  isBYOK: boolean,
  totals: PiRunTotals,
  sandboxCost: number
): ModelCost {
  const modelCost = computePiCost(model, totals.turns, isBYOK)
  if (sandboxCost <= 0) return modelCost

  return {
    ...modelCost,
    toolCost: sandboxCost,
    total: modelCost.total + sandboxCost,
  }
}

export class PiBlockHandler implements BlockHandler {
  canHandle(block: SerializedBlock): boolean {
    return block.metadata?.id === BlockType.PI
  }

  async execute(
    ctx: ExecutionContext,
    block: SerializedBlock,
    inputs: Record<string, any>
  ): Promise<BlockOutput | StreamingExecution> {
    const mode = parsePiMode(inputs.mode)
    const resolvedTask = asOptString(inputs.task)
    if (!resolvedTask) throw new Error('Task is required')
    const taskProjection = projectResolvedModelInput(
      ctx.resolvedSecretTraceRegistry,
      { task: resolvedTask },
      [['task']]
    )
    if (!taskProjection.complete || typeof taskProjection.value.task !== 'string') {
      refuseResolvedSecretProjection({
        site: 'pi.taskModelInput',
        message: 'Pi input could not be safely projected',
        registry: ctx.resolvedSecretTraceRegistry,
        inputPath: 'task',
      })
    }
    const task = taskProjection.value.task
    const configuredModel = asOptString(inputs.model) ?? requirePiDefaultModel()
    const successor = getPiModelSuccessor(configuredModel)
    const model = successor ?? configuredModel

    const providerId = getProviderFromModel(model)
    if (!isPiSupportedProvider(providerId)) {
      throw new Error(`Pi provider "${providerId}" is not supported`)
    }
    const piModel = resolvePiModelId(providerId, model)
    if (!piModel) {
      throw new Error(
        `Pi model "${model}" is not available for provider "${providerId}" in the installed Pi catalog. Choose a supported Pi model in the block settings.`
      )
    }
    await validateModelProvider(
      ctx.userId,
      ctx.workspaceId,
      configuredModel,
      ctx,
      successor ?? null
    )
    noticeDeprecatedModel(ctx, configuredModel, successor ?? null)

    const { apiKey, isBYOK } = await resolvePiModelKey({
      providerId,
      model,
      mode,
      workspaceId: ctx.workspaceId,
      apiKey: asRawString(inputs.apiKey),
      billingAttribution: ctx.metadata.billingAttribution,
    })

    const search = await this.resolveSearch(ctx, inputs, mode)
    if (mode !== 'local') await this.assertCloudGitHubAllowed(ctx, mode, inputs)

    const base = {
      model,
      piModel,
      providerId,
      apiKey,
      isBYOK,
      task,
      thinkingLevel: asOptString(inputs.thinkingLevel),
      ...(search ? { search } : {}),
      auditRun: ctx,
    }

    if (mode === 'cloud_review') {
      const owner = asOptString(inputs.owner)
      const repo = asOptString(inputs.repo)
      const githubToken = asRawString(inputs.githubToken)
      const pullNumber = parseOptionalNumberInput(inputs.pullNumber, 'pullNumber', {
        integer: true,
        min: 1,
      })
      if (!owner || !repo || !githubToken || pullNumber === undefined) {
        throw new Error(
          'Review Code requires repository owner, name, a GitHub token, and a pull request number'
        )
      }
      const reviewEventRaw = asOptString(inputs.reviewEvent) ?? 'COMMENT'
      if (!isReviewEvent(reviewEventRaw)) {
        throw new Error(`Invalid review event: ${reviewEventRaw}. Use COMMENT or REQUEST_CHANGES.`)
      }
      const params: PiCloudReviewRunParams = {
        ...base,
        mode: 'cloud_review',
        owner,
        repo,
        githubToken,
        pullNumber,
        reviewEvent: reviewEventRaw,
      }
      return this.runPi(ctx, block, runCloudReviewPi, params)
    }
    const skills = await resolvePiSkills(inputs.skills, ctx.workspaceId)

    const memoryConfig: PiMemoryConfig = {
      memoryType: asOptString(inputs.memoryType) as PiMemoryConfig['memoryType'],
      conversationId: asOptString(inputs.conversationId),
      slidingWindowSize: asOptString(inputs.slidingWindowSize),
      slidingWindowTokens: asOptString(inputs.slidingWindowTokens),
      model,
    }
    const contextualBase = {
      ...base,
      skills,
      initialMessages: await loadPiMemory(ctx, memoryConfig),
    }

    if (mode === 'local') {
      const host = asOptString(inputs.host)
      const username = asOptString(inputs.username)
      const repoPath = asOptString(inputs.repoPath)
      if (!host || !username || !repoPath) {
        throw new Error('Local Dev requires host, username, and repository path')
      }
      const usePrivateKey = inputs.authMethod === 'privateKey'
      const port = parseOptionalNumberInput(inputs.port, 'port', { integer: true, min: 1 }) ?? 22
      const sandboxCost: SandboxCostSink = { total: 0 }
      const tools = await buildSimToolSpecs(ctx, block.id, inputs.tools, sandboxCost)
      const params: PiLocalRunParams = {
        ...contextualBase,
        mode: 'local',
        repoPath,
        tools,
        ssh: {
          host,
          port,
          username,
          password: usePrivateKey ? undefined : asRawString(inputs.password),
          privateKey: usePrivateKey ? asRawString(inputs.privateKey) : undefined,
          passphrase: usePrivateKey ? asRawString(inputs.passphrase) : undefined,
        },
      }
      return this.runPi(ctx, block, runLocalPi, params, memoryConfig, sandboxCost)
    }

    const owner = asOptString(inputs.owner)
    const repo = asOptString(inputs.repo)
    const githubToken = asRawString(inputs.githubToken)
    if (!owner || !repo || !githubToken) {
      throw new Error(
        `${PI_CLOUD_MODE_LABELS[mode]} requires repository owner, name, and a GitHub token`
      )
    }

    if (mode === 'cloud_plan') {
      const params: PiCloudPlanRunParams = {
        ...contextualBase,
        mode: 'cloud_plan',
        owner,
        repo,
        githubToken,
        baseBranch: asOptString(inputs.baseBranch),
      }
      return this.runPi(ctx, block, runCloudPlanPi, params, memoryConfig)
    }
    // A `switch` subblock reaches a handler as the string 'true' when its value came
    // through a variable reference, an API trigger payload, or a legacy serialized
    // workflow (see the same coercion in `wait/handler`). A strict boolean compare
    // silently opened a draft PR and skipped Babysit entirely while the editor showed
    // the toggle on and Reviewer Mentions as required.
    const babysitMode = isSwitchEnabled(inputs.babysitMode)
    const reviewMentions = babysitMode ? parsePiReviewMentions(inputs.reviewMentions) : []
    if (babysitMode && reviewMentions.length === 0) {
      throw new Error(
        `${PI_CLOUD_MODE_LABELS[mode]} Babysit Mode requires at least one reviewer mention`
      )
    }
    const maxRounds = babysitMode
      ? (parseOptionalNumberInput(inputs.maxRounds, 'maxRounds', {
          integer: true,
          min: 1,
          max: 10,
        }) ?? 3)
      : undefined

    if (mode === 'cloud_branch') {
      const targetBranch = asOptString(inputs.targetBranch)
      if (!targetBranch) {
        throw new Error('Update PR requires a target branch')
      }
      const prState = asOptString(inputs.prState) ?? 'preserve'
      if (!isPullRequestState(prState)) {
        throw new Error('Invalid PR state. Use preserve, draft, or ready.')
      }
      const params: PiCloudBranchRunParams = {
        ...contextualBase,
        mode: 'cloud_branch',
        owner,
        repo,
        githubToken,
        targetBranch,
        baseBranch: asOptString(inputs.baseBranch),
        prTitle: asOptString(inputs.prTitle),
        prBody: asOptString(inputs.prBody),
        prState,
        ...(babysitMode
          ? {
              babysit: {
                maxRounds: maxRounds ?? 3,
                reviewMentions,
                ...(ctx.executionId ? { executionId: ctx.executionId } : {}),
              },
            }
          : {}),
      }
      return this.runPi(ctx, block, runCloudBranchPi, params, memoryConfig)
    }
    const params: PiCloudRunParams = {
      ...contextualBase,
      mode: 'cloud',
      owner,
      repo,
      githubToken,
      baseBranch: asOptString(inputs.baseBranch),
      branchName: asOptString(inputs.branchName),
      // `draft` defaults on, so the negative form is the one that must tolerate the
      // string: `'false'` from a variable reference would otherwise read as truthy
      // and open a draft PR against the user's explicit setting.
      draft: babysitMode ? false : isSwitchEnabled(inputs.draft, true),
      prTitle: asOptString(inputs.prTitle),
      prBody: asOptString(inputs.prBody),
      ...(babysitMode
        ? {
            babysit: {
              maxRounds: maxRounds ?? 3,
              reviewMentions,
              ...(ctx.executionId ? { executionId: ctx.executionId } : {}),
            },
          }
        : {}),
    }
    return this.runPi(ctx, block, runCloudPi, params, memoryConfig)
  }

  /**
   * Refuses a cloud run the permission group would refuse GitHub to: the GitHub
   * integration itself, then each GitHub tool the mode may call. Runs before the
   * sandbox, so a refused run costs nothing.
   */
  private async assertCloudGitHubAllowed(
    ctx: ExecutionContext,
    mode: PiCloudMode,
    inputs: Record<string, unknown>
  ): Promise<void> {
    const babysit =
      (mode === 'cloud' || mode === 'cloud_branch') && isSwitchEnabled(inputs.babysitMode)
    const toolIds = new Set([
      ...PI_CLOUD_GITHUB_TOOL_IDS[mode],
      ...(babysit ? PI_BABYSIT_GITHUB_TOOL_IDS : []),
    ])
    const scope = { userId: ctx.userId, workspaceId: ctx.workspaceId, ctx }
    try {
      await assertPermissionsAllowed({
        ...scope,
        toolOwnerBlockTypes: getBlockTypesByToolName('github_pr_v2'),
      })
      for (const toolId of toolIds) await assertPermissionsAllowed({ ...scope, toolId })
    } catch (error) {
      if (error instanceof IntegrationNotAllowedError || error instanceof ToolNotAllowedError) {
        throw new Error(`${PI_CLOUD_MODE_LABELS[mode]} uses GitHub. ${error.message}.`)
      }
      throw error
    }
  }

  /**
   * Resolves optional web search before mode dispatch, so a missing key fails the run with a setup
   * error instead of after a sandbox and a clone have been paid for.
   *
   * The host-side tool is built here rather than in a backend because it needs the
   * {@link ExecutionContext}, which backends never receive — they see only `{ onEvent, signal }`.
   * Sandbox modes get no host tool: they register a sandbox extension instead, so a spec built here
   * could never execute.
   */
  private async resolveSearch(
    ctx: ExecutionContext,
    inputs: Record<string, any>,
    mode: PiRunParams['mode']
  ): Promise<PiSearchConfig | undefined> {
    const provider = parsePiSearchProvider(inputs.searchProvider)
    if (provider === 'none') return undefined

    const { label, toolId } = PI_SEARCH_PROVIDERS[provider]

    // Authorization before credentials, which is the order `executeTool` itself uses and is
    // observable: reversed, a denied user's stored key is fetched and decrypted and they are told to
    // add a key instead of being denied. The preflight is also the only denylist check cloud
    // authoring gets, because its extension calls the provider directly and never reaches
    // `executeTool`.
    try {
      await assertPermissionsAllowed({
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
        toolId,
        toolOwnerBlockTypes: getBlockTypesByToolName(toolId),
        ctx,
      })
    } catch (error) {
      if (error instanceof IntegrationNotAllowedError || error instanceof ToolNotAllowedError) {
        throw new Error(
          `${label} search is not allowed based on your permission group settings. Set Internet Search to None or ask an admin to allow it.`
        )
      }
      throw error
    }

    const rawSearchApiKey = inputs.searchApiKey
    const apiKey = resolvePiSearchKey({
      provider,
      apiKey: asOptString(rawSearchApiKey),
    })
    const credentials = { provider, apiKey }
    if (mode === 'cloud' || mode === 'cloud_branch' || mode === 'cloud_plan') return credentials

    const searchInputProjection = projectResolvedModelInput(
      ctx.resolvedSecretTraceRegistry,
      { searchApiKey: rawSearchApiKey },
      [['searchApiKey']]
    )
    if (!searchInputProjection.complete) {
      refuseResolvedSecretProjection({
        site: 'pi.searchApiKeyInput',
        message: 'Pi search input could not be safely projected',
        registry: ctx.resolvedSecretTraceRegistry,
        inputPath: 'searchApiKey',
      })
    }
    const projectedApiKey = Object.is(searchInputProjection.value.searchApiKey, rawSearchApiKey)
      ? apiKey
      : resolvePiSearchKey({
          provider,
          apiKey: asOptString(searchInputProjection.value.searchApiKey),
        })

    return {
      ...credentials,
      tool: buildPiSearchToolSpec(ctx, credentials, mode, projectedApiKey),
    }
  }

  private isContentSelectedForStreaming(ctx: ExecutionContext, block: SerializedBlock): boolean {
    if (!ctx.stream) return false
    return (
      ctx.selectedOutputs?.some((outputId) => {
        if (outputId === block.id) return true
        return outputId === `${block.id}.content` || outputId === `${block.id}_content`
      }) ?? false
    )
  }

  private buildOutput(
    result: PiRunResult,
    mode: PiRunParams['mode'],
    model: string,
    isBYOK: boolean,
    startTime: number,
    startTimeISO: string,
    sandboxCost = 0
  ): NormalizedBlockOutput {
    const { totals } = result
    const endTime = Date.now()
    const cost = buildPiCost(model, isBYOK, totals, sandboxCost)
    return {
      content: totals.finalText,
      model,
      ...(mode === 'cloud_plan'
        ? {}
        : {
            changedFiles: result.changedFiles ?? [],
            diff: result.diff ?? '',
          }),
      ...(result.prUrl ? { prUrl: result.prUrl } : {}),
      ...(result.branch ? { branch: result.branch } : {}),
      ...(result.reviewUrl ? { reviewUrl: result.reviewUrl } : {}),
      ...(typeof result.commentsPosted === 'number'
        ? { commentsPosted: result.commentsPosted }
        : {}),
      ...(typeof result.rounds === 'number' ? { rounds: result.rounds } : {}),
      ...(typeof result.threadsClean === 'boolean' ? { threadsClean: result.threadsClean } : {}),
      ...(typeof result.checksGreen === 'boolean' ? { checksGreen: result.checksGreen } : {}),
      ...(typeof result.threadsResolved === 'number'
        ? { threadsResolved: result.threadsResolved }
        : {}),
      ...(typeof result.commitsPushed === 'number' ? { commitsPushed: result.commitsPushed } : {}),
      ...(typeof result.stopReason === 'string' ? { stopReason: result.stopReason } : {}),
      tokens: {
        input: totals.inputTokens,
        output: totals.outputTokens,
        total:
          totals.inputTokens +
          totals.outputTokens +
          totals.cacheReadTokens +
          totals.cacheWriteTokens,
        cacheRead: totals.cacheReadTokens,
        cacheWrite: totals.cacheWriteTokens,
      },
      cost,
      providerTiming: {
        startTime: startTimeISO,
        endTime: new Date(endTime).toISOString(),
        duration: endTime - startTime,
      },
    }
  }

  private async runPi<P extends PiRunParams>(
    ctx: ExecutionContext,
    block: SerializedBlock,
    backend: PiBackendRun<P>,
    params: P,
    memoryConfig?: PiMemoryConfig,
    /**
     * One sink for every Sim-paid sandbox this block touches. Local mode fills it
     * from the Function tools it runs host-side; cloud modes fill it from the
     * sandbox the agent itself runs in. They are mutually exclusive in practice,
     * and sharing one total means neither can be forgotten at the point the cost
     * is folded into the block's output.
     */
    sandboxCost: SandboxCostSink = { total: 0 }
  ): Promise<BlockOutput | StreamingExecution> {
    const startTime = Date.now()
    const startTimeISO = new Date(startTime).toISOString()

    logger.info('Executing Pi block', {
      blockId: block.id,
      mode: params.mode,
      model: params.model,
      workflowId: ctx.workflowId,
      executionId: ctx.executionId,
    })

    if (this.isContentSelectedForStreaming(ctx, block)) {
      const output: NormalizedBlockOutput = { content: '', model: params.model }
      const stream = new ReadableStream<Uint8Array>({
        start: async (controller) => {
          const encoder = new TextEncoder()
          try {
            const result = await backend(params, {
              onEvent: (event) => {
                if (params.mode === 'cloud_plan') return
                const text = streamTextForEvent(event)
                if (text) controller.enqueue(encoder.encode(text))
              },
              signal: ctx.abortSignal,
              sandboxCost,
            })
            if (result.totals.errorMessage) {
              const error = new Error(result.totals.errorMessage)
              attachTrustedExecutionCost(
                error,
                buildPiCost(params.model, params.isBYOK, result.totals, sandboxCost.total)
              )
              controller.error(error)
              return
            }
            if (params.mode === 'cloud_plan' && result.totals.finalText) {
              controller.enqueue(encoder.encode(result.totals.finalText))
            }
            Object.assign(
              output,
              this.buildOutput(
                result,
                params.mode,
                params.model,
                params.isBYOK,
                startTime,
                startTimeISO,
                sandboxCost.total
              )
            )
            if (memoryConfig) {
              await appendPiMemory(
                ctx,
                memoryConfig,
                params.task,
                result.memoryText ?? result.totals.finalText
              )
            }
            controller.close()
          } catch (error) {
            controller.error(error)
          }
        },
      })

      return {
        stream,
        execution: {
          success: true,
          output,
          blockId: block.id,
          logs: [],
          metadata: { startTime: startTimeISO, duration: 0 },
          isStreaming: true,
        } as StreamingExecution['execution'] & { blockId: string },
      }
    }

    const result = await backend(params, {
      onEvent: () => {},
      signal: ctx.abortSignal,
      sandboxCost,
    })
    if (result.totals.errorMessage) {
      /*
       * The backend returned, so the sandbox was billed and the sink holds the
       * charge — but this throw skips `buildOutput`, which is what would have
       * published it. Carrying the cost on the error is what keeps a session
       * whose agent reported a failure from being run for free, the same way the
       * Function handler carries its tool cost onto the error it raises.
       */
      const error = new Error(result.totals.errorMessage)
      attachTrustedExecutionCost(
        error,
        buildPiCost(params.model, params.isBYOK, result.totals, sandboxCost.total)
      )
      throw error
    }
    if (memoryConfig) {
      await appendPiMemory(
        ctx,
        memoryConfig,
        params.task,
        result.memoryText ?? result.totals.finalText
      )
    }
    return this.buildOutput(
      result,
      params.mode,
      params.model,
      params.isBYOK,
      startTime,
      startTimeISO,
      sandboxCost.total
    )
  }
}
