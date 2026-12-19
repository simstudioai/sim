// GENERATED — do not edit. Source of truth: mothership worker packages/contracts/src/protocol.ts
// Regenerate with `bun run contracts:sync` in the worker.

import { FileOwnerContext } from "./file-owner";
/**
 * The sim⇄worker wire protocol surface — THE shared source of truth (P3, S31).
 *
 * This file is COPIED VERBATIM into the sim repo by `bun run contracts:sync`
 * (`apps/sim/lib/mothership/generated/protocol.ts`); `check:contract-sync` fails the build
 * when the copies drift (S39). Sim imports these types, so schema skew is a compile error
 * on either side; the worker's zod validators are type-asserted against these shapes in
 * http/server.ts, so the runtime contract cannot drift from this file either.
 *
 * PROTOCOL_VERSION gates self-hosted version skew (S43): bump it on ANY breaking change to
 * the payloads or frames below. The worker answers a mismatched client with an honest 426
 * instead of undefined behavior.
 */

import { z } from "zod";
import { AssistantImage, AssistantSearch, AssistantSearchLevel } from "./assistant";
import { ChatPolicy } from "./chat-policy";
import { IntegrationCatalogContext } from "./integration-catalog";
import { ResourceAddress } from "./resources";
import { SimConnection } from "./sim-transport";

export const PROTOCOL_VERSION = 2;

/** Model-authored intent labels for one top-level tool activity, carried in tool arguments. */
export const ToolActivity = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  id: z.string().trim().min(1).max(64),
  completedTitle: z.string().trim().min(1).max(120).optional(),
});
export type ToolActivity = z.infer<typeof ToolActivity>;

/** Existing Sim secret names; plaintext credentials never enter this tool's arguments. */
export const ConnectSlackBotInputSchema = z.strictObject({
  displayName: z.string().trim().min(1).max(255),
  description: z.string().max(1_000).optional(),
  signingSecretEnvVar: z.string().trim().min(1).max(1_024),
  botTokenEnvVar: z.string().trim().min(1).max(1_024),
});

/** Activity acknowledged through a completed leg, scoped to one emitter's lifetime. */
export interface StreamActivityReceipt {
  emitterId: string;
  sequence: number;
}

/** Applied response state: text uses UTF-16 units; activity positions belong to their emitter. */
export interface StreamResponseReceipt {
  receivedTextChars?: number | undefined;
  receivedActivity?: StreamActivityReceipt | undefined;
}

const ActivityReceiptSchema = z.object({
  emitterId: z.string().min(1).max(128),
  sequence: z.number().int().nonnegative().safe(),
}) satisfies z.ZodType<StreamActivityReceipt>;

/** HTTP and fleet delivery accept the same bounded response receipt. */
export const ResponseReceiptSchema = z.object({
  receivedTextChars: z.number().int().nonnegative().safe().optional(),
  receivedActivity: ActivityReceiptSchema.optional(),
}) satisfies z.ZodType<StreamResponseReceipt>;

const InventoryNamed = z.object({ id: z.string(), name: z.string() });
const WorkspaceInventorySchema = z.object({
  workspaceName: z.string().optional(),
  workflows: z.array(
    z.object({ id: z.string(), name: z.string(), folder: z.string().optional(), deployed: z.boolean() }),
  ),
  tables: z.array(InventoryNamed),
  knowledgeBases: z.array(InventoryNamed),
  files: z.array(z.object({ path: z.string(), size: z.number().optional() })),
  skills: z.array(
    z.object({ id: z.string().optional(), name: z.string(), description: z.string().optional() }),
  ),
  customTools: z.array(z.object({ id: z.string(), title: z.string() })),
  mcpServers: z.array(InventoryNamed),
  credentials: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      provider: z.string().optional(),
      type: z.string().optional(),
    }),
  ),
  secrets: z.array(z.string()),
  truncated: z.array(z.string()),
});

/** Composer choices are a closed catalog; credentials and provider routes stay server-owned. */
export const ModelSelectionSchema = z
  .object({
    model: z.enum(["gpt-6-astra", "gpt-6-sol", "claude-opus-5-5", "claude-opus-5"]),
    fastMode: z.boolean().default(false),
  })
  .refine(
    (selection) =>
      !selection.fastMode || selection.model === "gpt-6-astra" || selection.model === "gpt-6-sol",
    {
      message: "Fast mode is available only for GPT-6 Astra and GPT-6 Sol",
    },
  );
export type ModelSelection = z.infer<typeof ModelSelectionSchema>;

/** Desktop capabilities and bounded session hints, supplied by Sim for this turn. */
export const DesktopContextSchema = z.object({
  /** The desktop host OS; absent from builds that predate Windows support, which means macOS. */
  platform: z.enum(["darwin", "win32", "linux"]).optional(),
  localFiles: z.boolean().optional(),
  computerUse: z.boolean().default(false),
  computerUseAppCommands: z.boolean().default(false),
  /** The desktop runs browser_fill_saved_login; absent from builds that predate it. */
  browserSavedLogins: z.boolean().optional(),
  browser: z.boolean().default(false),
  /**
   * Sim shows a `wait_for_user` call as its reason with a Done button and settles it on Done, a
   * chat message or its timeout. Absent from Sims that cannot, which keep the agent ending its
   * turn to wait instead.
   */
  waitForUser: z.boolean().default(false),
  terminal: z.boolean().default(false),
  terminals: z
    .array(
      z.object({
        id: z.string().min(1).max(64),
        cwd: z.string().max(1024).optional(),
        running: z.string().max(1024).optional(),
        interactive: z.boolean().optional(),
        active: z.boolean().optional(),
        /** The short shell kind, e.g. "zsh", "bash", "pwsh", "powershell" or "cmd". */
        shell: z.string().max(32).optional(),
      }),
    )
    .max(20)
    .default([]),
  browserSessions: z
    .array(
      z.object({
        hostname: z.string().max(253),
        evidence: z.enum(["cookies", "sign-in-completed"]),
        lastObservedAt: z.string().max(64),
      }),
    )
    .max(20)
    .default([]),
});
export type DesktopContext = z.infer<typeof DesktopContextSchema>;

/**
 * Capabilities Sim computes for a turn's owner from organization flags, plan and ownership.
 * The worker hides a gated command, skill or prompt section when its entitlement is absent.
 * This only controls what the agent is told about: Sim re-checks every operation, because
 * the list travels in a forgeable payload. The wire accepts any name, so Sim can add one
 * before the worker learns it.
 */
export const ENTITLEMENTS = {
  dashboards: "dashboards",
  tests: "tests",
  changelog: "changelog",
  people: "people",
  myActivity: "my-activity",
} as const;
export type Entitlement = (typeof ENTITLEMENTS)[keyof typeof ENTITLEMENTS];
export const Entitlements = z.array(z.string().min(1).max(64)).max(32);

/** What opened a turn when no person typed it: "task", Sim's wake for a background-task
 * notification (21-background-tasks.md); "job", Sim's schedule for one occurrence of a scheduled
 * job (D92), its message the job brief. Absent on a person's turn. */
export const TurnOrigin = z.enum(["task", "job"]);
export type TurnOrigin = z.infer<typeof TurnOrigin>;

export const ChatPayloadSchema = z
  .strictObject({
    desktop: DesktopContextSchema.optional(),
    simConnection: SimConnection.optional(),
    message: z.string().min(1),
    ...ResponseReceiptSchema.shape,
    userId: z.string().min(1),
    /** Bump-gated (S43): when present and mismatched the worker answers 426, never undefined behavior. */
    protocolVersion: z.number().int().optional(),
    messageId: z.uuid().optional(),
    chatId: z.uuid().optional(),
    /** Every chat has exactly one authoritative workspace or organization owner. */
    workspaceId: z.uuid().optional(),
    organizationId: z.string().min(1).max(200).optional(),
    mode: z.enum(["agent", "assistant", "plan"]).optional(),
    benchmark: z.literal(true).optional(),
    assistantSearch: AssistantSearch.optional(),
    assistantFast: z.boolean().optional(),
    assistantSearchLevel: AssistantSearchLevel.optional(),
    assistantImages: z.array(AssistantImage).max(5).optional(),
    /** Restricts an Assistant chat; nothing that would widen it may come with it. */
    chatPolicy: ChatPolicy.optional(),
    /** Workflow-scoped chats (the workflow-page copilot): the agent anchors to this workflow. */
    workflowId: z.string().optional(),
    integrationCatalog: IntegrationCatalogContext.optional(),
    entitlements: Entitlements.default([]),
    /** Accepted for wire compatibility with current sim builds; unused — the CLI now
     * executes on the sim side under sim's own authentication, so no credential crosses. */
    delegationToken: z.string().optional(),
    /** Enterprise BYOK: the customer's own Anthropic key. Pins the native backend for the
     * run; in-memory only — never persisted, logged, or on spans (S27). */
    byokApiKey: z.string().optional(),
    /** User attachments / @-mentions the UI packed with the message. */
    context: z
      .array(
        z.object({
          type: z.string(),
          content: z.string(),
          tag: z.string().optional(),
          path: z.string().optional(),
          resource: ResourceAddress.optional(),
        }),
      )
      .default([]),
    userTimezone: z.string().optional(),
    /** Explicit client-executor declaration (see contracts ChatRequest.clientCapabilities);
     * the worker accepts and ignores it — dispatch semantics live on the sim side. */
    clientCapabilities: z.array(z.string()).default([]),
    /** Recorded on the turn's user_message event. */
    origin: TurnOrigin.optional(),
    /** Per-turn effort dial (user-selected in the composer); absent = deployment default. */
    effort: z.enum(["none", "low", "medium", "high", "xhigh", "max"]).optional(),
    modelSelection: ModelSelectionSchema.optional(),
    /** Workspace orientation (contracts ChatRequest.inventory): names and ids per world. */
    inventory: WorkspaceInventorySchema.optional(),
    fileOwnerProtocolVersion: FileOwnerContext.shape.fileOwnerProtocolVersion.optional(),
    project: FileOwnerContext.shape.project,
    fileOwnerCapabilities: FileOwnerContext.shape.fileOwnerCapabilities.optional(),
  })
  .superRefine((value, ctx) => {
    if (
      value.benchmark &&
      (value.mode !== "plan" ||
        !value.organizationId ||
        !value.chatId ||
        !value.messageId ||
        value.context.length > 0 ||
        value.inventory ||
        value.desktop ||
        value.integrationCatalog ||
        value.assistantSearch ||
        value.assistantSearchLevel ||
        value.assistantFast !== undefined ||
        value.assistantImages ||
        value.workflowId ||
        value.origin ||
        value.message.length > 20_000)
    )
      ctx.addIssue({
        code: "custom",
        message: "Benchmark requires a fresh organization Plan request with only a bounded task brief",
      });
    if (value.effort === "none" && value.modelSelection?.model !== "gpt-6-sol")
      ctx.addIssue({
        code: "custom",
        path: ["effort"],
        message: "None effort is available only for GPT-6 Sol",
      });
    if (value.assistantSearchLevel !== undefined && value.mode !== "assistant")
      ctx.addIssue({ code: "custom", message: "Search levels require Assistant mode" });
    if (value.assistantSearchLevel && (value.modelSelection || value.assistantFast !== undefined))
      ctx.addIssue({
        code: "custom",
        message: "Search level cannot include another model selection or Fast flag",
      });
    if (
      value.chatPolicy &&
      (value.mode !== "assistant" ||
        value.context.length > 0 ||
        value.assistantImages?.length ||
        value.integrationCatalog)
    )
      ctx.addIssue({
        code: "custom",
        message: "A restricted chat takes Assistant turns without attachments or integrations",
      });
    if (value.assistantFast !== undefined && value.mode !== "assistant")
      ctx.addIssue({ code: "custom", message: "Fast Search requires Assistant mode" });
    if (value.assistantFast && value.modelSelection)
      ctx.addIssue({ code: "custom", message: "Fast Search cannot include another model selection" });
    if (Boolean(value.workspaceId) === Boolean(value.organizationId))
      ctx.addIssue({ code: "custom", message: "Exactly one workspaceId or organizationId is required" });
    if (value.organizationId && !value.mode)
      ctx.addIssue({ code: "custom", message: "Organization chats require an explicit mode" });
    if ((value.organizationId || value.mode === "assistant") && value.workflowId)
      ctx.addIssue({ code: "custom", message: "Organization and Assistant chats cannot select a workflow" });
    if (value.assistantImages?.length && !value.organizationId)
      ctx.addIssue({ code: "custom", message: "Assistant images require organization scope" });
    if (
      value.mode !== "assistant" &&
      !value.organizationId &&
      (value.assistantSearch || value.assistantImages)
    )
      ctx.addIssue({ code: "custom", message: "Assistant context requires Assistant mode" });
  });

// The stream fields mothership-stream-v1 payloads share. Each is `?: T | undefined`, so
// `.optional()`; the stream file spreads these shapes into its payload schemas.

/** A pause or terminal acknowledges all preceding activity only after the receiver handles it. */
export const StreamActivityCheckpointSchema = z.object({
  activityReceipt: ActivityReceiptSchema.optional(),
});
export type StreamActivityCheckpoint = z.infer<typeof StreamActivityCheckpointSchema>;

/** Main-assistant text position within this run, measured in UTF-16 code units. */
export const StreamTextPositionSchema = z.object({
  textOffset: z.number().int().nonnegative().safe().optional(),
});
export type StreamTextPosition = z.infer<typeof StreamTextPositionSchema>;

/** Successful completion states the complete main-answer size, including any replayed prefix. */
export const StreamTextCompletionSchema = z.object({
  textLength: z.number().int().nonnegative().safe().optional(),
});
export type StreamTextCompletion = z.infer<typeof StreamTextCompletionSchema>;

/**
 * Replayed tool activity is presentation only; it never authorizes execution or approval.
 * `workspaceId` is the requested operation target, authorized independently by Sim.
 */
export const StreamToolReplaySchema = z.object({
  replay: z.literal(true).optional(),
  workspaceId: z.string().optional(),
});
export type StreamToolReplay = z.infer<typeof StreamToolReplaySchema>;

/**
 * How long the worker waits for one handed tool call's result, measured from the hand-off.
 * Sim converts it to an absolute deadline on receipt, persists it with the call (a takeover
 * re-run inherits what remains) and settles the call, cancellation included, by
 * `deadlineMs - TOOL_DEADLINE_SETTLE_MARGIN_MS`: approval wait, pickup, execution and lease
 * extensions all fit inside it. Sim policy may only end a call sooner. Absent = the
 * receiver's own bounds. `waitTimeoutMs`, for a workflow tool (`run_workflow`,
 * `run_workflow_until_block`, `run_from_block`, `run_block`) on a Sim that declares
 * {@link WORKFLOW_TOOL_WAIT_TIMEOUT_CAPABILITY}: how long Sim waits for the call's run to
 * settle once it starts waiting on it. A run still going then keeps going and the call settles
 * with a {@link WorkflowToolRunningResult}. Absent = held until the run settles.
 */
export const StreamToolDeadlineSchema = z.object({
  deadlineMs: z.number().int().positive().optional(),
  waitTimeoutMs: z.number().int().positive().optional(),
});
export type StreamToolDeadline = z.infer<typeof StreamToolDeadlineSchema>;

/**
 * Room between Sim settling a call and the worker's own bound for it: Sim's resume-gate
 * grace plus the time its result takes to reach the worker.
 */
export const TOOL_DEADLINE_SETTLE_MARGIN_MS = 90_000;

/**
 * The tool the agent calls when it is truly blocked on the user in the desktop browser (signing
 * in, a second factor, a captcha). The run parks until Sim settles it: Done, a chat message or
 * the call's timeout. Offered only when {@link DesktopContext.waitForUser} is set.
 */
export const WAIT_FOR_USER_TOOL = "wait_for_user";
/** How long a `wait_for_user` call waits when the agent names no timeout, in seconds. */
export const WAIT_FOR_USER_DEFAULT_SECONDS = 300;
export const WAIT_FOR_USER_MAX_SECONDS = 900;

export const WaitForUserInputSchema = z.strictObject({
  reason: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .describe(
      'One short line shown to the user above a Done button, saying what they need to do, e.g. "Sign in to Acme to continue".',
    ),
  timeoutSeconds: z
    .number()
    .int()
    .min(30)
    .max(WAIT_FOR_USER_MAX_SECONDS)
    .optional()
    .describe(`How long to wait for the user, in seconds. Default ${WAIT_FOR_USER_DEFAULT_SECONDS}.`),
});

/** The `clientCapabilities` token a Sim sends when it honors `StreamToolDeadline`. */
export const TOOL_DEADLINE_CAPABILITY = "tool-deadline";

/**
 * The `clientCapabilities` token a Sim sends when this turn may copy files within or between
 * workspaces it can reach (`files copy`) without negotiated file owners, so also where Projects
 * are off.
 */
export const WORKSPACE_FILE_COPY_CAPABILITY = "workspace-file-copy";

/**
 * The `clientCapabilities` token a Sim sends when its CLI's synchronous `workflows run` takes
 * `--wait-timeout`: a run still going then continues in the background and the command prints
 * its run record and exits 4, so the worker waits on it in slices.
 */
export const WORKFLOW_RUN_WAIT_TIMEOUT_CAPABILITY = "workflow-run-wait-timeout";

/**
 * The `clientCapabilities` token a Sim sends when it honors `StreamToolDeadline.waitTimeoutMs`
 * on a workflow tool call: a run that outlasts it continues and the call settles with a
 * {@link WorkflowToolRunningResult}, so the worker waits on the run in slices.
 */
export const WORKFLOW_TOOL_WAIT_TIMEOUT_CAPABILITY = "workflow-tool-wait-timeout";

/**
 * A workflow tool call's output when its run outlasted the call's `waitTimeoutMs`: the run is
 * still going under `executionId`, readable as a run of `workflowId` (`workflows runs wait`).
 */
export interface WorkflowToolRunningResult {
  status: "running";
  executionId: string;
  workflowId: string;
  message?: string | undefined;
}

/** POST /api/mothership — the chat request sim sends. */
export interface ChatRequest extends StreamResponseReceipt {
  fileOwnerProtocolVersion?: 1 | undefined;
  project?: FileOwnerContext["project"] | undefined;
  fileOwnerCapabilities?: FileOwnerContext["fileOwnerCapabilities"] | undefined;
  desktop?: DesktopContext | undefined;
  effort?: "none" | "low" | "medium" | "high" | "xhigh" | "max" | undefined;
  modelSelection?: ModelSelection | undefined;
  simConnection?: SimConnection | undefined;
  message: string;
  userId: string;
  /** Bump-gated (S43): senders include it; the worker 426s on mismatch. */
  protocolVersion?: number | undefined;
  messageId?: string | undefined;
  chatId?: string | undefined;
  /** Exactly one owner is required, independently of the selected mode. */
  workspaceId?: string | undefined;
  organizationId?: string | undefined;
  mode?: "agent" | "assistant" | "plan" | undefined;
  /** Restricted discovery run with isolated memory; only the benchmark runner sets this. */
  benchmark?: true | undefined;
  assistantSearch?: AssistantSearch | undefined;
  assistantFast?: boolean | undefined;
  assistantSearchLevel?: AssistantSearchLevel | undefined;
  assistantImages?: AssistantImage[] | undefined;
  chatPolicy?: ChatPolicy | undefined;
  /** Workflow-scoped chats (the workflow-page copilot): the agent anchors to this workflow. */
  workflowId?: string | undefined;
  /** Authorized discovery selectors; schemas stay in Sim's catalog. */
  integrationCatalog?: IntegrationCatalogContext | undefined;
  /** Capabilities Sim computed for this turn's owner; see {@link ENTITLEMENTS}. */
  entitlements?: string[] | undefined;
  /** Deprecated: unused since the CLI moved to sim-side in-process execution (no
   * credential crosses the wire); accepted so current senders keep validating. */
  delegationToken?: string | undefined;
  /** Enterprise BYOK: customer's own key; per-run instance, zero retention (S27). */
  byokApiKey?: string | undefined;
  /** User attachments / @-mentions packed with the message. */
  context?: ChatContextItem[] | undefined;
  userTimezone?: string | undefined;
  /**
   * What the CALLER can execute client-side. PRESENT = an explicit declaration — an
   * empty array means "I pick up nothing", so sim-side dispatch must skip client-pickup
   * grace windows and run tools server-side immediately. ABSENT = older/unknown caller —
   * dispatch keeps its conservative grace (deploy-skew safe: a stale tab that predates
   * this field still gets waited on). Known capability: "workflow-tool-pickup". Sim also
   * declares its own {@link TOOL_DEADLINE_CAPABILITY}, {@link WORKSPACE_FILE_COPY_CAPABILITY},
   * {@link WORKFLOW_RUN_WAIT_TIMEOUT_CAPABILITY} and {@link WORKFLOW_TOOL_WAIT_TIMEOUT_CAPABILITY}
   * here.
   */
  clientCapabilities?: string[] | undefined;
  /**
   * What exists in the workspace, by name and id, so the agent orients without a round
   * of listings per world (an orientation turn on dev spent nine tool rounds and ~20K
   * tokens learning this). Names, ids and skill descriptions — never a tree, never
   * contents — and each world capped; a capped world is named in `truncated` so the agent
   * lists it itself.
   * Rendered as a request-local trailing message, never into the transcript.
   */
  inventory?: WorkspaceInventory | undefined;
}

export interface WorkspaceInventory {
  workspaceName?: string | undefined;
  workflows: { id: string; name: string; folder?: string | undefined; deployed: boolean }[];
  tables: { id: string; name: string }[];
  knowledgeBases: { id: string; name: string }[];
  /** `files/...` paths as the CLI prints them. */
  files: { path: string; size?: number | undefined }[];
  /**
   * The skill catalog: the agent loads a matching skill with `skills get <id>`. `id` and
   * `description` are optional so either side can ship first.
   */
  skills: { id?: string | undefined; name: string; description?: string | undefined }[];
  customTools: { id: string; title: string }[];
  mcpServers: { id: string; name: string }[];
  credentials: { id: string; name: string; provider?: string | undefined; type?: string | undefined }[];
  /** Names only, by construction. */
  secrets: string[];
  /** Worlds with more entries than listed. */
  truncated: string[];
}

export interface ChatContextItem {
  type: string;
  content: string;
  tag?: string | undefined;
  path?: string | undefined;
  /** Requested resource identity; Sim authorizes access independently on every read. */
  resource?: ResourceAddress | undefined;
}

/** POST /api/tools/resume — deferred tool results. */
export interface ResumeRequest extends StreamResponseReceipt {
  streamId: string;
  results: ResumeResult[];
  /**
   * Enterprise BYOK, re-resolved by sim per call (S27: context-only, zero retention).
   * A LIVE run keeps its key inside the loop closure and ignores this; a DEAD run's
   * continuation leg has no closure, so without it that leg would silently fall back
   * to the hosted key mid-chat.
   */
  byokApiKey?: string | undefined;
}

export interface ResumeResult {
  callId: string;
  name?: string | undefined;
  data?: unknown | undefined;
  success?: boolean | undefined;
}

/** POST /api/streams/explicit-abort */
export const AbortRequest = z.strictObject({ messageId: z.uuid() });
export type AbortRequest = z.infer<typeof AbortRequest>;

/**
 * POST /api/streams/replay (sim's inbound key only): the run's response rebuilt from the
 * durable log for a reader whose cursor fell off sim's replay ring. Read-only: the owner,
 * its emitter, its lease and its parked calls are untouched. The SSE leg restores what
 * the receipt lacks, follows the log, and ends with `complete` at a terminal or with one
 * `MothershipStreamV1ReplayEndEnvelope` (mothership-stream-v1.ts) otherwise.
 */
export const StreamReplayRequest = z.strictObject({
  streamId: z.uuid(),
  chatId: z.uuid(),
  /** The chat's user; a mismatch answers 404 like an unknown run. */
  userId: z.string().min(1),
  ...ResponseReceiptSchema.shape,
});
export type StreamReplayRequest = z.infer<typeof StreamReplayRequest>;

/** Accepted Stop intent is distinct from an observed terminal worker run. */
export interface AbortResponse {
  stopped: boolean;
  settled: boolean;
}

/** POST /api/streams/steer. Acceptance means "queued"; application is acknowledged by a
 * `run`/`steering_applied` frame carrying the steeringId — a caller that never sees the
 * ack re-sends the content as an ordinary message (loss-free without liveness proof). */
export interface SteerRequest {
  messageId: string;
  steeringId?: string | undefined;
  content: string;
}

/**
 * The images one run takes in steers over its whole life. With a turn's own five they stay
 * under the twenty image and document blocks a model request holds.
 */
export const MAX_RUN_STEERED_IMAGES = 10;

/** The most attachments and mentions one steer carries: Sim's MAX_CHAT_CONTEXTS for a turn. */
export const MAX_STEER_CONTEXTS = 100;

/**
 * POST /api/streams/steer/v2: steer the live run `messageId` with one immutable input, answered
 * with its durable disposition, which a retry of the same body reads back. Only `not_applied`
 * (or a 422) lets the caller send the input as a new turn, with the steeringId as its
 * messageId; a turn for an input a run applied is refused. Refusals keep nothing:
 * - 400: an invalid body, or images outside an organization chat (`steering_scope`).
 * - 404 `steering_target_missing`: no such run (or not admitted yet).
 * - 409 `steering_conflict`: a different input under this steeringId.
 * - 422 `steering_image_limit`: past MAX_RUN_STEERED_IMAGES, applied images included. Final
 *   for the run: send the input as the next turn once the run ends.
 * - 429 `steering_capacity`: the pending queue is full; retryable once the run applies it.
 */
export const SteerV2Request = z.strictObject({
  messageId: z.uuid(),
  steeringId: z.uuid(),
  content: z.string().min(1).max(1_048_576),
  /** Attachments and @-mentions, rendered into the steer the way a turn renders its own. */
  context: ChatPayloadSchema.shape.context.unwrap().max(MAX_STEER_CONTEXTS).default([]),
  /** Only an organization chat accepts images, as for a turn (400 otherwise). */
  assistantImages: ChatPayloadSchema.shape.assistantImages,
});
export type SteerV2Request = z.infer<typeof SteerV2Request>;

/**
 * - `queued`: accepted; the run applies it at its next model step, or ends first and then
 *   reports `not_applied`.
 * - `applied`: logged into the run's model input, which its next model request carries (as
 *   v1's frame means). `eventSeq` is its steering_input event in the chat
 *   log and `textOffset` the main answer's length when it applied (UTF-16 code units), the
 *   same values the `steering_applied` frame carries.
 * - `not_applied`: the run ended, or was stopped, before applying it, and never will. A run
 *   that would apply it only by exceeding its usage limit, or one whose input the request
 *   supplies (an execution, a structured response), ends instead and reports this.
 *
 * A steeringId belongs to the run of the chat that first accepted it: a retry naming another
 * run of the chat reads that run's disposition.
 */
export const SteerV2Response = z.discriminatedUnion("status", [
  z.strictObject({ steeringId: z.string(), status: z.literal("queued") }),
  z.strictObject({
    steeringId: z.string(),
    status: z.literal("applied"),
    eventSeq: z.number().int().positive(),
    textOffset: z.number().int().nonnegative(),
  }),
  z.strictObject({ steeringId: z.string(), status: z.literal("not_applied") }),
]);
export type SteerV2Response = z.infer<typeof SteerV2Response>;

/**
 * POST /api/streams/steer/v2/disposition: what became of the input `steeringId`, read without
 * sending it. It never queues, renders or claims anything. An input the chat holds answers as
 * a retry of it on /api/streams/steer/v2 would (the chat-wide identity included). One it does
 * not hold answers `not_applied` once the run `messageId` has ended or stopped, since no
 * steer could reach it any more, and `unknown` while the run is live: nothing was delivered,
 * and sending it is still the caller's choice. A run that does not exist (or another
 * tenant's) is a 404 `steering_target_missing`, as for a steer.
 */
export const SteerDispositionRequest = z.strictObject({
  messageId: z.uuid(),
  steeringId: z.uuid(),
});
export type SteerDispositionRequest = z.infer<typeof SteerDispositionRequest>;

export const SteerDispositionResponse = z.discriminatedUnion("status", [
  ...SteerV2Response.options,
  z.strictObject({ steeringId: z.string(), status: z.literal("unknown") }),
]);
export type SteerDispositionResponse = z.infer<typeof SteerDispositionResponse>;

/** POST /api/chats/fork — copy a selected conversation snapshot, never live execution. */
export const ForkChatRequest = z
  .strictObject({
    sourceChatId: z.uuid(),
    newChatId: z.uuid(),
    workspaceId: z.uuid().optional(),
    organizationId: z.string().min(1).max(200).optional(),
    userId: z.string().min(1),
    upToMessageId: z.string().min(1),
    includeResponse: z.boolean(),
    fileIds: z.record(z.string().min(1), z.string().min(1)),
    fileKeys: z.record(z.string().min(1), z.string().min(1)),
  })
  .refine((scope) => Boolean(scope.workspaceId) !== Boolean(scope.organizationId), {
    message: "Exactly one workspaceId or organizationId is required",
  });
export type ForkChatRequest = z.infer<typeof ForkChatRequest>;

export const ForkChatResponse = z.strictObject({
  chatId: z.uuid(),
  sourceThroughSeq: z.number().int().positive(),
});
export type ForkChatResponse = z.infer<typeof ForkChatResponse>;

/** POST /api/generate-chat-title */
export const TitleRequest = z.strictObject({
  message: z.string().min(1),
  /** Bounded, authorized scope and resource names for disambiguating the user's topic. */
  context: z.string().max(6_000).optional(),
  /** Enterprise BYOK pins the title call because it reads user content. */
  byokApiKey: z.string().optional(),
  /** Optional metering identity for callers without a persisted chat yet. */
  chatId: z.uuid().optional(),
  workspaceId: z.uuid().optional(),
  organizationId: z.string().min(1).max(200).optional(),
  userId: z.string().optional(),
});
export type TitleRequest = z.infer<typeof TitleRequest>;

/** The 426 body for protocol version skew (S43). */
export interface ProtocolMismatch {
  error: "protocol_version_mismatch";
  expected: number;
  got: number;
  message: string;
}

/**
 * POST /api/mothership/execute — headless execution, with optional conversation replay.
 * The caller supplies the conversation and authorized catalog selectors. The worker
 * runs one loop and streams mothership-stream-v1 frames. Ordinary executions resolve
 * selected integrations through Sim; benchmark profiles expose only their stage's reads.
 */
/** Restricted, fresh-conversation benchmark stages; the supplied spec never enters the prompt wholesale. */
export const BenchmarkExecution = z.discriminatedUnion("stage", [
  z.strictObject({ stage: z.literal("distill") }),
  z.strictObject({ stage: z.literal("reconstruct"), spec: z.string().min(1) }),
  z.strictObject({ stage: z.literal("resolve"), spec: z.string().min(1) }),
]);
export type BenchmarkExecution = z.infer<typeof BenchmarkExecution>;

export interface ExecuteRequest extends StreamResponseReceipt {
  /** Organization Plan scope is reserved for reference-resolving benchmark executions. */
  organizationId?: string | undefined;
  mode?: "plan" | undefined;
  benchmark?: BenchmarkExecution | undefined;
  /** Optional per-call output bound for stateless structured stages (1–32768 tokens). */
  maxOutputTokens?: number | undefined;
  simConnection?: SimConnection | undefined;
  effort?: ChatRequest["effort"];
  modelSelection?: ModelSelection | undefined;
  messages: ExecuteMessage[];
  /** Replay stored turns before one new user message (optionally preceded by a system prompt). */
  useConversationHistory?: boolean | undefined;
  /** JSON schema for structured output; enforced by instruction + caller-side validation. */
  responseFormat?: unknown | undefined;
  userId: string;
  protocolVersion?: number | undefined;
  workspaceId?: string | undefined;
  chatId?: string | undefined;
  messageId?: string | undefined;
  integrationCatalog?: IntegrationCatalogContext | undefined;
  delegationToken?: string | undefined;
  /** Enterprise BYOK: one-shot executions pin the customer key like chat turns (S27). */
  byokApiKey?: string | undefined;
}

export interface ExecuteMessage {
  role: "system" | "user" | "assistant";
  content: string;
}
