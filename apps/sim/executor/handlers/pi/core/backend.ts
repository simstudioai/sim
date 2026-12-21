/**
 * The seam between the Pi handler and its execution environments. The handler
 * resolves shared credentials and mode-specific context, then hands a
 * {@link PiRunParams} to one backend ({@link PiBackendRun}) selected by `mode`.
 * Contextual modes receive skills and memory. Create PR may then compose the internal Babysit
 * continuation without exposing pull-request content to conversation memory.
 * Backends own environment-specific execution and report progress through
 * {@link PiRunContext.onEvent}.
 */

import type { TSchema } from 'typebox'
import type { SandboxCostSink } from '@/lib/execution/remote-sandbox/types'
import type { SSHConnectionConfig } from '@/lib/internal/ssh/client'
import type { Message } from '@/executor/handlers/agent/types'
import type { PiEvent, PiRunTotals } from '@/executor/handlers/pi/core/events'
import type { PiSearchProvider } from '@/executor/handlers/pi/core/keys'
import type { ExecutionContext } from '@/executor/types'
import type { PiSupportedProvider } from '@/providers/pi-provider-configs'

/** A conversation message seeded into the Pi run (subset of the Agent block's message). */
export type PiMessage = Pick<Message, 'role' | 'content'>

/** A resolved skill (name + full content) made available to Pi. */
export interface PiSkill {
  name: string
  content: string
}

/** SSH connection parameters for Local Dev (subset of the shared SSH config). */
export type PiSshConnection = Pick<
  SSHConnectionConfig,
  'host' | 'port' | 'username' | 'password' | 'privateKey' | 'passphrase'
>

/** Result of invoking a tool Pi called. */
export interface PiToolResult {
  text: string
  /** Reported to Pi by throwing `text` from the converted tool; see `toPiTool` for why. */
  isError: boolean
}

/**
 * A tool exposed to Pi in a backend-neutral shape (the SSH file/bash tools and
 * adapted Sim tools both use it). The local backend converts these into Pi
 * `customTools`; keeping them Pi-SDK-free keeps this seam typed.
 */
export interface PiToolSpec {
  name: string
  description: string
  parameters: TSchema
  /**
   * Guideline bullets Pi folds into the system prompt while the tool is active. This is the
   * trusted channel: a `description` travels in the provider request's tool-definition array, so
   * guidance placed there carries the same trust level as the payload it describes. Dropped in
   * Review Code, which supplies a sealed `customPrompt` instead.
   */
  promptGuidelines?: string[]
  execute: (args: Record<string, unknown>) => Promise<PiToolResult>
}

/** Optional web search for a Pi run, resolved by the handler before mode dispatch. */
export interface PiSearchConfig {
  provider: PiSearchProvider
  apiKey: string
  /**
   * Host-side tool for the SDK modes. Absent for sandbox modes, which register a sandbox extension
   * instead, so a spec built there could never execute.
   */
  tool?: PiToolSpec
}

interface PiRunBaseParams {
  /** Sim's catalog ID, retained for billing and output. */
  model: string
  /** Exact provider-relative model ID declared by the installed Pi catalog. */
  piModel: string
  providerId: PiSupportedProvider
  apiKey: string
  isBYOK: boolean
  task: string
  thinkingLevel?: string
  search?: PiSearchConfig
  /** The workflow run the agent works for, named in the audit trail of what it writes to GitHub. */
  auditRun?: ExecutionContext
}

interface PiContextualRunParams extends PiRunBaseParams {
  skills: PiSkill[]
  initialMessages: PiMessage[]
}

/** Parameters for a local (SSH) Pi run. */
export interface PiLocalRunParams extends PiContextualRunParams {
  mode: 'local'
  ssh: PiSshConnection
  repoPath: string
  tools: PiToolSpec[]
}

/** Parameters for a cloud (E2B) Pi run that opens a PR. */
export interface PiCloudRunParams extends PiContextualRunParams {
  mode: 'cloud'
  owner: string
  repo: string
  githubToken: string
  baseBranch?: string
  branchName?: string
  draft: boolean
  prTitle?: string
  prBody?: string
  babysit?: PiCloudBabysitOptions
}

/** Parameters for a cloud (E2B) Pi run that inspects a disposable checkout and returns a plan. */
export interface PiCloudPlanRunParams extends PiContextualRunParams {
  mode: 'cloud_plan'
  owner: string
  repo: string
  githubToken: string
  baseBranch?: string
}

/** Optional post-creation Babysit configuration for Create PR. */
interface PiCloudBabysitOptions {
  maxRounds: number
  reviewMentions: string[]
  executionId?: string
}

export type PiPullRequestState = 'preserve' | 'draft' | 'ready'

/** Parameters for a cloud (E2B) Pi run that updates an existing branch and its pull request. */
export interface PiCloudBranchRunParams extends PiContextualRunParams {
  mode: 'cloud_branch'
  owner: string
  repo: string
  githubToken: string
  targetBranch: string
  baseBranch?: string
  prTitle?: string
  prBody?: string
  prState: PiPullRequestState
  babysit?: PiCloudBabysitOptions
}

/** Parameters for a cloud (E2B) Pi run that reviews an existing PR. */
export interface PiCloudReviewRunParams extends PiRunBaseParams {
  mode: 'cloud_review'
  owner: string
  repo: string
  githubToken: string
  pullNumber: number
  reviewEvent: 'COMMENT' | 'REQUEST_CHANGES'
}

/** Internal parameters for babysitting the pull request associated with an authoring branch. */
export interface PiBabysitContinuationParams extends PiContextualRunParams {
  owner: string
  repo: string
  githubToken: string
  pullNumber: number
  maxRounds: number
  reviewMentions: string[]
  executionId?: string
  executionBudgetMs?: number
}

export type PiRunParams =
  | PiLocalRunParams
  | PiCloudRunParams
  | PiCloudPlanRunParams
  | PiCloudBranchRunParams
  | PiCloudReviewRunParams

/** Progress callbacks and cancellation passed into a backend run. */
export interface PiRunContext {
  onEvent: (event: PiEvent) => void
  signal?: AbortSignal
  /**
   * Where a backend reports the cost of Sim-provisioned compute it used.
   *
   * Both modes can fill it, from different sources. Cloud modes run the agent in
   * a Sim-paid sandbox and report that session. Local mode drives the caller's
   * own machine over SSH, so the agent itself costs Sim nothing — but the Sim
   * tools it calls still run here, and a `function_execute` among them bills its
   * own remote sandbox into the same total.
   *
   * The handler folds whatever lands here into the block's `toolCost`, which is
   * what keeps a BYOK Pi run — model unbilled by definition — from reporting no
   * cost at all for compute Sim actually paid for.
   */
  sandboxCost?: SandboxCostSink
}

/** Final result of a Pi run. */
export interface PiRunResult {
  totals: PiRunTotals
  /** Text eligible for conversation memory; defaults to `totals.finalText`. */
  memoryText?: string
  changedFiles?: string[]
  diff?: string
  prUrl?: string
  branch?: string
  reviewUrl?: string
  commentsPosted?: number
  rounds?: number
  threadsClean?: boolean
  checksGreen?: boolean
  threadsResolved?: number
  commitsPushed?: number
  stopReason?: string
}

/** A Pi execution backend. Implemented by the local (SSH) and cloud (E2B) runners. */
export type PiBackendRun<P extends PiRunParams = PiRunParams> = (
  params: P,
  context: PiRunContext
) => Promise<PiRunResult>
