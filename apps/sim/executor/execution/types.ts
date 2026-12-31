import type { WorkflowExecutionPrincipal } from '@sim/auth/principal'
import type { Edge } from '@xyflow/react'
import type { BillingAttributionSnapshot } from '@/lib/billing/core/attribution'
import type { AsyncExecutionCorrelation } from '@/lib/core/async-jobs/types'
import type { CustomPiiPattern } from '@/lib/guardrails/pii-entities'
import type { RunPersonClaim } from '@/lib/internal/principals/run-person-claim'
import type { NodeMetadata } from '@/executor/dag/types'
import type {
  BlockLog,
  BlockState,
  ExecutionResumer,
  ExecutorDelegationOrigin,
  NormalizedBlockOutput,
  StartBlockRunMetadata,
  StreamingExecution,
  UnrecordedModelCost,
} from '@/executor/types'
import type {
  ResolvedSecretTraceProvenanceV1,
  ResolvedSecretTraceRegistry,
} from '@/executor/utils/resolved-secret-trace-registry'
import type { RunFromBlockContext } from '@/executor/utils/run-from-block'
import type { SubflowType } from '@/stores/workflows/workflow/types'

export interface ExecutionMetadata {
  requestId: string
  executionId: string
  workflowId: string
  workspaceId: string
  userId: string
  /**
   * Person whose permission group gates this run — the gate, separate from
   * {@link userId}, which is the billing/rate actor and the credential subject.
   * Spread onto the execution context (and so onto the pause snapshot) so a
   * trigger with no acting person to charge does not end up gating on the
   * bystander it bills. Tri-state; see the field of the same name on the
   * context's `ExecutionMetadata` in `@/executor/types`.
   */
  capabilityGovernedUserId?: string | null
  /** Whether that person's access grants count: their own write, never a stand-in's. */
  capabilityGovernedHoldsGrants?: boolean
  /** Original authenticated caller. Billing and executor user IDs never replace it. */
  principal: WorkflowExecutionPrincipal
  /** Immutable actor/payer decision captured before execution. */
  billingAttribution?: BillingAttributionSnapshot
  sessionUserId?: string
  /** Whose personal variables a run with no caller reads; null when the workflow lends none. */
  workflowUserId?: string | null
  triggerType: string
  triggerBlockId?: string
  useDraftState: boolean
  startTime: string
  isClientSession?: boolean
  enforceCredentialAccess?: boolean
  /**
   * The run entered through the anonymous public-API path, so nobody in the
   * workspace triggered it. Unlike a schedule, webhook, or workspace API key —
   * all configured by someone here, which is why those still fall back to the
   * workflow owner's personal variables — this endpoint is callable by anyone,
   * and resolving one human's personal namespace for an anonymous caller is not
   * something the owner opted into. Such runs use the workspace's own billing
   * principal for both environment slices instead.
   */
  isPublicApiAccess?: boolean
  pendingBlocks?: string[]
  resumeFromSnapshot?: boolean
  resumeTerminalNoop?: boolean
  /** Other durable pauses remain after the current context resumes. */
  resumeHasPendingPauses?: boolean
  /** Who resumed this attempt, for operations that act as the run's person. */
  resumedBy?: ExecutionResumer
  /** See {@link ExecutorDelegationOrigin.personClaim}; read it through `readRunPersonClaim`. */
  personClaim?: RunPersonClaim
  /** Original workflow block ID, before loop/parallel sentinel resolution. */
  stopAfterBlockId?: string
  /** A resumed pause completed the stop target before the engine starts. */
  stopAfterBlockReached?: boolean
  credentialAccountUserId?: string
  workflowStateOverride?: {
    blocks: Record<string, any>
    edges: Edge[]
    loops?: Record<string, any>
    parallels?: Record<string, any>
    variables?: Record<string, unknown>
    deploymentVersionId?: string
  }
  /**
   * Deployment version a deployed run executes instead of the active one, chosen
   * and validated by the application use case. A resumed run ignores it: resume
   * reloads the version its durable log admitted.
   */
  pinnedDeploymentVersionId?: string
  largeValueExecutionIds?: string[]
  largeValueKeys?: string[]
  fileKeys?: string[]
  allowLargeValueWorkflowScope?: boolean
  callChain?: string[]
  correlation?: AsyncExecutionCorrelation
  /** A dry run's overrides, recorded on its log so a rerun can name them again. */
  overrides?: RunOverrides
  executionMode?: 'sync' | 'stream' | 'async'
  /**
   * Deployed-chat thinking policy half of the SSE dual gate. Persisted so HITL
   * resume can re-enable thinking frames without hardcoding false.
   */
  includeThinking?: boolean
  /**
   * Deployed-chat tool lifecycle policy half of the SSE dual gate. Persisted so
   * HITL resume can re-enable tool frames without coupling them to thinking.
   * Explicit false distinguishes new snapshots from legacy snapshots that
   * inherit the thinking policy.
   */
  includeToolCalls?: boolean
  /**
   * Run-level agent-events opt-in. True only on surfaces that consume thinking
   * and tool lifecycle events (canvas Run, dual-gated public chat). Enables the
   * live streaming tool loops and provider thinking-summary requests; when
   * unset, providers behave exactly as they did before agent events existed.
   */
  agentEvents?: boolean
}

export interface SerializableExecutionState {
  blockStates: Record<string, BlockState>
  executedBlocks: string[]
  blockLogs: BlockLog[]
  decisions: {
    router: Record<string, string>
    condition: Record<string, string>
  }
  completedLoops: string[]
  loopExecutions?: Record<string, any>
  parallelExecutions?: Record<string, any>
  parallelBlockMapping?: Record<string, any>
  activeExecutionPath: string[]
  pendingQueue?: string[]
  remainingEdges?: Edge[]
  resumeTerminalNoop?: boolean
  dagIncomingEdges?: Record<string, string[]>
  deactivatedEdges?: string[]
  nodesWithActivatedEdge?: string[]
  completedPauseContexts?: string[]
  /** Server execution that produced this state; callers must still verify it against storage. */
  sourceExecutionId?: string
  /** Server-only closure authorizing offloaded values carried by trusted restored state. */
  trustedLargeValueAccess?: {
    executionIds: string[]
    largeValueKeys: string[]
    fileKeys: string[]
  }
  /** Encrypted-only provenance for Secrets-tab values resolved during this execution. */
  resolvedSecretTraceProvenance?: ResolvedSecretTraceProvenanceV1
  /** Exact-value provenance for mutable workflow variables, keyed by persisted variable id. */
  workflowVariableResolvedSecretTraceProvenance?: Record<string, ResolvedSecretTraceProvenanceV1>
  /** Exact-value provenance for the persisted workflow input. Absence means legacy/untracked. */
  workflowInputResolvedSecretTraceProvenance?: ResolvedSecretTraceProvenanceV1
  /** Encrypted candidates for the persisted terminal output. Absence means legacy/untracked. */
  finalOutputResolvedSecretTraceProvenance?: ResolvedSecretTraceProvenanceV1
  /** Presence distinguishes current checkpoints from legacy states that predate provenance. */
  resolvedSecretTraceCheckpointVersion?: 1
}

/**
 * Represents the iteration state of an ancestor subflow in a nested chain.
 * Used to propagate parent iteration context through SSE events for both
 * loop-in-loop and parallel-in-parallel nesting hierarchies.
 */
export interface ParentIteration {
  iterationCurrent: number
  iterationTotal?: number
  iterationType: SubflowType
  iterationContainerId: string
}

export interface IterationContext {
  iterationCurrent: number
  iterationTotal?: number
  iterationType: SubflowType
  /**
   * Block ID of the loop or parallel container owning this iteration.
   * Optional because generic `<loop.index>` references may resolve before
   * the container ID is known (e.g., via `context.loopScope` fallback).
   * Always present on {@link ParentIteration} entries since those are built
   * from fully resolved ancestor loops.
   */
  iterationContainerId?: string
  parentIterations?: ParentIteration[]
}

/**
 * Metadata passed to block handlers that execute within subflow contexts
 * (loops, parallels, child workflows). Extends the DAG node metadata with
 * runtime identifiers needed for execution tracking.
 */
export interface WorkflowNodeMetadata extends Pick<
  NodeMetadata,
  'subflowType' | 'subflowId' | 'branchIndex' | 'branchTotal' | 'originalBlockId' | 'isLoopNode'
> {
  nodeId: string
  loopId?: string
  parallelId?: string
  executionOrder?: number
}

export interface ChildWorkflowContext {
  /** The workflow block's ID in the parent execution */
  parentBlockId: string
  /** Display name of the child workflow */
  workflowName: string
  /** Child workflow ID */
  workflowId: string
  /** Nesting depth (1 = first level child) */
  depth: number
}

export interface BlockCompletionCallbackData {
  input?: unknown
  output: NormalizedBlockOutput
  /**
   * Encrypted candidates active in this block call. Internal durable consumers
   * filter them against the exact value that crosses a storage boundary.
   */
  resolvedSecretTraceProvenance?: ResolvedSecretTraceProvenanceV1
  /** Internal encrypted candidates filtered against the display envelope during projection. */
  displayResolvedSecretTraceProvenance?: ResolvedSecretTraceProvenanceV1
  executionTime: number
  startedAt: string
  executionOrder: number
  endedAt: string
  /** Per-invocation unique ID linking this workflow block execution to its child block events. */
  childWorkflowInstanceId?: string
  /** Root or child-workflow-scoped block identity used to match externally selected outputs. */
  outputBlockId?: string
}

export interface ExecutionCallbacks {
  onStream?: (streamingExec: StreamingExecution) => Promise<void>
  onBlockStart?: (
    blockId: string,
    blockName: string,
    blockType: string,
    executionOrder: number,
    iterationContext?: IterationContext,
    childWorkflowContext?: ChildWorkflowContext
  ) => Promise<void>
  onBlockComplete?: (
    blockId: string,
    blockName: string,
    blockType: string,
    output: BlockCompletionCallbackData,
    iterationContext?: IterationContext,
    childWorkflowContext?: ChildWorkflowContext
  ) => Promise<void>
  /** Fires immediately after instanceId is generated, before child execution begins. */
  onChildWorkflowInstanceReady?: (
    blockId: string,
    childWorkflowInstanceId: string,
    iterationContext?: IterationContext,
    executionOrder?: number,
    childWorkflowContext?: ChildWorkflowContext
  ) => Promise<void>
}

/** In-flight block-output redaction policy (the resolved `blockOutputs` stage). */
export interface PiiBlockOutputRedaction {
  enabled: boolean
  /** Presidio entity types to mask. Empty = redact all detected PII. */
  entityTypes: string[]
  /** Language whose Presidio recognizers apply. */
  language: string
  /** User-supplied custom regex patterns applied alongside `entityTypes`. */
  customPatterns?: CustomPiiPattern[]
}

/** A mocked block reached by a test run, carrying the inputs its execution log shows. */
export interface MockedBlockCall {
  blockId: string
  blockName: string
  blockType: string
  input: Record<string, unknown>
  /** Set inside a parallel: which branch made the call. */
  branchIndex?: number
}

/** A tool call an Agent block made that the test answers instead of the tool. */
export interface MockedToolCall {
  /** The calling Agent's workflow block id (never a parallel-branch clone id). */
  blockId: string
  toolId: string
  /** The arguments the model sent, with credentials and internal context removed. */
  input: Record<string, unknown>
}

/** One block of a workflow a test run entered, as the executor will run it. */
export interface TestWorkflowBlock {
  id: string
  name: string
  type: string
  params: Record<string, unknown>
}

/**
 * Hooks a workflow test run installs. Every workflow the run executes, the tested one and each
 * child, announces its blocks with `enterWorkflow` before running; the test matches its mocks
 * and spies against those blocks by name. A mocked block awaits `resolveMock` in place of its
 * handler; everything after the handler (normalization, redaction, logging, edges) runs as
 * usual. A mocked tool call awaits `resolveToolMock` in place of the tool. Child workflow
 * executions inherit the hooks, except a custom block's source workflow, which a test mocks as a
 * whole, and a workflow an Agent calls as a tool, which runs without them.
 */
export interface ExecutionTestHooks {
  /** `resolvedSecretTraceRegistry` redacts what this run sends back to the test. */
  enterWorkflow(workflow: {
    workflowId: string
    /** The deployment this execution loaded; null when it loaded the draft. */
    deploymentVersionId: string | null
    blocks: TestWorkflowBlock[]
    resolvedSecretTraceRegistry: ResolvedSecretTraceRegistry | undefined
  }): Promise<void>
  /** Whether this block's handler is replaced; ids are workflow block ids, never clone ids. */
  mocksBlock(blockId: string): boolean
  resolveMock(call: MockedBlockCall, abortSignal?: AbortSignal): Promise<NormalizedBlockOutput>
  /** Whether this Agent block's calls to this tool are answered by the test. */
  mocksTool(blockId: string, toolId: string): boolean
  resolveToolMock(call: MockedToolCall, abortSignal?: AbortSignal): Promise<Record<string, unknown>>
  /** Whether the test records this block's inputs and output while it runs for real. */
  spiesBlock(blockId: string): boolean
  recordSpy(call: { blockId: string; input: unknown; output: unknown }): void
}

/**
 * A dry run's overrides as a rerun names them again, never a mock's output: each entry a block
 * selector, `<blockId>` for a block of the workflow it started and `<workflowId>.<blockId>` for one
 * of a workflow it called.
 */
export interface RunOverrides {
  /** Blocks whose writes it sent (`run.allow`). */
  allow: string[]
  /** Blocks answered with outputs the caller passed (`run.mocks`). */
  mocks: string[]
  /** Blocks of the workflow it started answered with their outputs in another run. */
  mocksFrom?: { runId: string; blocks: string[] }
}

/** Where a call that may change state outside the run was made: a block of one executing workflow. */
export interface SideEffectSite {
  workflowId: string
  /** The workflow block id, never a parallel-branch clone id; null when the caller named none. */
  blockId: string | null
  blockName: string | null
  blockType: string | null
}

/** A block of one executing workflow, which the block executor always knows. */
export interface SideEffectBlockSite extends SideEffectSite {
  blockId: string
  blockName: string
  blockType: string
  /** The block's resolved `operation` input; null for a block without one. */
  operation: string | null
}

/** The MCP server and tool an MCP block's operation names. */
export interface McpCallTarget {
  server: string
  tool: string
}

/** A tool call made at a block of one executing workflow. */
export interface ToolCallSite extends SideEffectSite {
  toolId: string
  /** The MCP server and tool, for the MCP block's `mcp_run_operation`; null for any other tool. */
  mcp: McpCallTarget | null
}

/**
 * Why a dry run held back a call that is not a plain write: `placeholder`, a read whose request
 * holds a placeholder an answer returned ({@link SideEffectPolicy.sendsPlaceholder}); `mcp-read-only`,
 * an MCP call whose server declares the tool read-only and not destructive, a claim Sim cannot verify.
 */
export type StubReason = 'placeholder' | 'mcp-read-only'

/** A tool call the run answers instead of sending, with the request it would have sent. */
export interface StubbedToolCall extends ToolCallSite {
  /** Why a call that is not a plain write was held back; unset for a plain write. */
  reason?: StubReason
  /**
   * JSON Schemas of outputs the call learned beside the tool's declared ones, sampled into its
   * placeholder too: an MCP tool's discovered `outputSchema`, as `structuredContent`.
   */
  discoveredOutputs?: Record<string, unknown>
  /** The request with credentials, secrets and PII redacted; null when that cannot be vouched for. */
  request: Record<string, unknown> | null
  /**
   * The tool's `dryRunOutput` of the masked params, redacted with `request`; null when the tool
   * declares none or it cannot be built or vouched for, leaving the placeholder the sample alone.
   */
  echoed: Record<string, unknown> | null
}

/** A block the run answers instead of running its handler. */
export interface AnsweredBlockCall extends SideEffectBlockSite {
  /**
   * The inputs its log shows, redacted like a stubbed write's request (null when that cannot be
   * vouched for); built only when the block is recorded as stubbed rather than mocked.
   */
  input: () => Promise<Record<string, unknown> | null>
}

/** A network request code made in the isolate, decided before its host sends it. */
interface CodeNetworkRequest {
  /** The method as `fetch` sends it (`normalizeFetchMethod`); GET when the code named none. */
  method: string
  /** The names of the headers it carries, never their values. */
  headerNames: string[]
  /**
   * The URL, header values and body it sends, unredacted: only searched for the run's placeholders
   * (a read that would send one is stubbed), never recorded.
   */
  url: string
  headerValues: string[]
  body: string | undefined
  /**
   * What the request would send (method, capped origin and path with query parameter names, header
   * names, a capped body; never a header value), redacted like a stubbed write's request; null
   * when that cannot be vouched for. Built only when the request is recorded as stubbed.
   */
  describe: () => Promise<Record<string, unknown> | null>
}

/** How a run treats the network of one run of code, from {@link SideEffectPolicy.codeNetwork}. */
export interface CodeNetworkPolicy {
  /**
   * Told before the code runs in a remote sandbox (shell, Python, JavaScript with imports, a
   * selected sandbox or file system), whose network the run cannot see. Code that runs in the
   * isolate instead has each network request decided by {@link onRequest}.
   */
  ranInRemoteSandbox(): void
  /** Whether the request is sent, or answered with an empty stubbed response instead. */
  onRequest(request: CodeNetworkRequest): Promise<'send' | 'stub'>
}

/**
 * How a run treats work that may change state outside it: a dry run, or a workflow test's
 * unmocked writes. Unlike {@link ExecutionTestHooks}, every child execution inherits it, including
 * a workflow an Agent calls as a tool, so a child's writes follow the run that started it. Tool
 * calls meet it in `tools/side-effects.ts`; the block executor consults it before each block's
 * handler. Its presence alone also means the run keeps nothing beyond its log: an Agent writes no
 * memory, and files uploaded to a provider's Files API are deleted once the call settles. Where
 * only the log is at hand, the `test` trigger says the same.
 */
export interface SideEffectPolicy {
  /**
   * Whether this write tool call is sent or answered with {@link stubCall}. Records an allowed
   * block's sent write.
   */
  decideWrite(call: ToolCallSite): 'send' | 'stub'
  /**
   * The network policy of code about to run at `site`: code run through `function_execute` (a
   * Function block's, a Condition's expressions, or code an Agent's model wrote), or a While or Do
   * While loop's condition.
   */
  codeNetwork(site: SideEffectSite): CodeNetworkPolicy
  /** Records a call that was not sent and returns the placeholder output answering it. */
  stubCall(call: StubbedToolCall): Record<string, unknown>
  /**
   * Whether the list {@link stubCall} records into is full, so a call's request would only be
   * counted: building it is wasted work.
   */
  stubbedFull(): boolean
  /**
   * Whether `sent`, what a read would send, holds a value one of the run's placeholders returned
   * (a placeholder row's id): such a read depends on a write that was never sent, so it is answered
   * with {@link stubCall} instead.
   */
  sendsPlaceholder(sent: unknown): boolean
  /** Whether this block is answered with {@link answerBlock} instead of running its handler. */
  answersBlock(block: SideEffectBlockSite): boolean
  /**
   * Whether the run has answered this block, or a call it made, with a placeholder (its mock is
   * not one), or its `output` carries one it was handed, so the output may hold made-up values.
   */
  answeredWithPlaceholder(block: SideEffectBlockSite, output: unknown): boolean
  /** The output answering a block that does not run: its mock, or a recorded placeholder. */
  answerBlock(call: AnsweredBlockCall): Promise<NormalizedBlockOutput>
}

export interface ContextExtensions {
  workspaceId?: string
  executionId?: string
  largeValueExecutionIds?: string[]
  largeValueKeys?: string[]
  fileKeys?: string[]
  allowLargeValueWorkflowScope?: boolean
  userId?: string
  principal?: WorkflowExecutionPrincipal
  /** Canonical signed execution identity inherited by regular nested workflows. */
  executorDelegationOrigin?: ExecutorDelegationOrigin
  /**
   * Immutable actor/payer decision for this execution. Child workflow
   * executions receive it here (they carry no full metadata), so internal
   * tool calls inside the child still attach the billing attribution header.
   * Takes precedence over `metadata.billingAttribution` when both are set.
   */
  billingAttribution?: BillingAttributionSnapshot
  /** The invoking run's {@link ExecutionContext.unrecordedModelCost}, for a child billed on its log. */
  unrecordedModelCost?: UnrecordedModelCost
  stream?: boolean
  selectedOutputs?: string[]
  edges?: Array<{ source: string; target: string }>
  isDeployedContext?: boolean
  enforceCredentialAccess?: boolean
  isChildExecution?: boolean
  resumeFromSnapshot?: boolean
  resumePendingQueue?: string[]
  remainingEdges?: Array<{
    source: string
    target: string
    sourceHandle?: string
    targetHandle?: string
  }>
  dagIncomingEdges?: Record<string, string[]>
  snapshotState?: SerializableExecutionState
  resolvedSecretTraceRegistry?: ResolvedSecretTraceRegistry
  workflowInputResolvedSecretTraceProvenance?: ResolvedSecretTraceProvenanceV1
  metadata?: ExecutionMetadata
  /**
   * The gate subject a same-workspace child workflow inherits from the run that invoked it, so its
   * blocks decide about the same person, with the same grants, as the parent's. Absent when the
   * parent declared none, and for a custom block's child, which runs as the publisher.
   */
  inheritedGovernedSubject?: Pick<
    ExecutionMetadata,
    'capabilityGovernedUserId' | 'capabilityGovernedHoldsGrants'
  >
  /**
   * Trusted run metadata injected into the Start block output when its
   * "Add run metadata" toggle is enabled. Built server-side at the two
   * Executor construction sites — never from caller-supplied input.
   */
  startRunMetadata?: StartBlockRunMetadata
  /**
   * AbortSignal for cancellation support.
   * When aborted, the execution should stop gracefully.
   */
  abortSignal?: AbortSignal
  includeFileBase64?: boolean
  base64MaxBytes?: number
  /**
   * When enabled, every block output is masked in-flight before downstream blocks
   * consume it. Resolved from the org/workspace PII redaction policy's
   * `blockOutputs` stage. Serializable, so it crosses into the trigger.dev worker.
   */
  piiBlockOutputRedaction?: PiiBlockOutputRedaction
  onStream?: (streamingExecution: StreamingExecution) => Promise<void>
  onBlockStart?: (
    blockId: string,
    blockName: string,
    blockType: string,
    executionOrder: number,
    iterationContext?: IterationContext,
    childWorkflowContext?: ChildWorkflowContext
  ) => Promise<void>
  onBlockComplete?: (
    blockId: string,
    blockName: string,
    blockType: string,
    output: BlockCompletionCallbackData,
    iterationContext?: IterationContext,
    childWorkflowContext?: ChildWorkflowContext
  ) => Promise<void>

  /** Context identifying this execution as a child of a workflow block */
  childWorkflowContext?: ChildWorkflowContext

  /** Fires immediately after instanceId is generated, before child execution begins. */
  onChildWorkflowInstanceReady?: (
    blockId: string,
    childWorkflowInstanceId: string,
    iterationContext?: IterationContext,
    executionOrder?: number,
    childWorkflowContext?: ChildWorkflowContext
  ) => Promise<void>

  /**
   * Run-from-block configuration. When provided, executor runs in partial
   * execution mode starting from the specified block.
   */
  runFromBlockContext?: RunFromBlockContext

  /**
   * Stop execution after this block completes. Used for "run until block" feature.
   */
  stopAfterBlockId?: string

  testHooks?: ExecutionTestHooks
  sideEffects?: SideEffectPolicy

  /**
   * Ordered list of workflow IDs in the current call chain, used for cycle detection.
   * Each hop appends the current workflow ID before making outgoing requests.
   */
  callChain?: string[]

  /**
   * The Sim user watching this run's live block stream, when there is exactly one
   * and they are a known, authenticated workspace member — i.e. an editor/manual
   * run. Deliberately UNSET on chat deployments, public API, webhook, and schedule
   * runs, whose stream consumer may be an anonymous external visitor.
   *
   * Used to decide whether a custom block may stream the SOURCE workflow's block
   * events across the invocation boundary: only if this viewer has access to the
   * source workspace. Absent means the boundary holds, so every surface that does
   * not opt in is fail-closed by default.
   */
  liveTraceViewerUserId?: string

  /**
   * Block callbacks that ONLY emit to the live stream — they never write the invoking
   * run's progress markers. `onBlockStart`/`onBlockComplete` above are persist-then-emit
   * composites: on the invoking run they write block names and I/O into that run's
   * `LoggingSession` before reaching the stream.
   *
   * A custom block's child must reach the emit half and never the persist half. The
   * stream is gated per viewer against the source workspace, but a persisted marker is
   * keyed by the PARENT execution and is readable by anyone with parent-workspace access
   * long after that check — so persisting the source workflow's block names there would
   * leak them past the boundary the gate exists to hold.
   */
  liveStreamCallbacks?: Pick<ExecutionCallbacks, 'onBlockStart' | 'onBlockComplete'>
}

export interface WorkflowInput {
  [key: string]: unknown
}

interface BlockStateReader {
  getBlockState(blockId: string, currentNodeId?: string): BlockState | undefined
  getBlockOutput(blockId: string, currentNodeId?: string): NormalizedBlockOutput | undefined
  hasExecuted(blockId: string): boolean
}

export interface BlockStateWriter {
  setBlockOutput(
    blockId: string,
    output: NormalizedBlockOutput,
    executionTime?: number,
    resolvedSecretTraceProvenance?: ResolvedSecretTraceProvenanceV1,
    answeredWithPlaceholder?: boolean
  ): void
  setBlockState(blockId: string, state: BlockState): void
  deleteBlockState(blockId: string): void
  unmarkExecuted(blockId: string): void
}

export type BlockStateController = BlockStateReader & BlockStateWriter
