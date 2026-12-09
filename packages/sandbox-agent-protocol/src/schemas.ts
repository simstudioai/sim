import { z } from 'zod'
import {
  SANDBOX_AGENT_MAX_LIST_DEPTH,
  SANDBOX_AGENT_MAX_OUTPUT_BYTES,
  SANDBOX_AGENT_MAX_TIMEOUT_MS,
  SANDBOX_AGENT_PROTOCOL_VERSION,
} from './constants'
import { SANDBOX_NETWORK_GATE_NONCE } from './network-gate'
import { sandboxAgentFilePathError, sandboxAgentPathError } from './paths'

/** Closed set of error codes an agent response may carry. */
const SANDBOX_AGENT_ERROR_CODES = [
  'unauthorized',
  'invalid_request',
  'invalid_path',
  'not_found',
  'not_a_file',
  'not_a_directory',
  'permission_denied',
  'too_large',
  'process_key_conflict',
  'too_many_processes',
  'method_not_allowed',
  'network_gate_closed',
  'overloaded',
  'internal',
] as const

export type SandboxAgentErrorCode = (typeof SANDBOX_AGENT_ERROR_CODES)[number]

/**
 * Every non-2xx response body. `observedBytes` accompanies `too_large` on a file read, carrying
 * the size the agent saw when it refused.
 */
export const sandboxAgentErrorBodySchema = z.object({
  error: z.object({
    code: z.enum(SANDBOX_AGENT_ERROR_CODES),
    message: z.string(),
    observedBytes: z.number().int().nonnegative().optional(),
  }),
})

export type SandboxAgentErrorBody = z.infer<typeof sandboxAgentErrorBodySchema>

/** An absolute sandbox path without NUL bytes or `..` segments. */
const sandboxAgentPathSchema = z.string().superRefine((path, context) => {
  const problem = sandboxAgentPathError(path)
  if (problem) context.addIssue({ code: 'custom', message: problem })
})

/** A file-API path: absolute as above, or relative to the file identity's home. */
const sandboxAgentFilePathSchema = z.string().superRefine((path, context) => {
  const problem = sandboxAgentFilePathError(path)
  if (problem) context.addIssue({ code: 'custom', message: problem })
})

/** Client-generated idempotency key; one key names at most one launched process. */
export const sandboxAgentProcessKeySchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)

const ENVIRONMENT_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

/** NUL cannot cross `execve`, so a name or value holding one is refused, not truncated. */
const sandboxAgentEnvironmentSchema = z.record(
  z.string().regex(ENVIRONMENT_NAME),
  z.string().refine((value) => !value.includes('\0'), 'Environment values cannot contain NUL')
)

const sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/)

/** Same shape as the app's `SessionCliVerification`: expected SHA-256 per artifact path. */
export const sandboxAgentCliVerificationSchema = z.object({
  path: sandboxAgentPathSchema,
  artifacts: z.record(sandboxAgentPathSchema, sha256HexSchema),
})

export type SandboxAgentCliVerification = z.infer<typeof sandboxAgentCliVerificationSchema>

const sandboxAgentProcessUserSchema = z.enum(['root', 'user'])

/**
 * `POST /v1/processes`. Exactly one of `argv` (executed directly) or `shell` (run by
 * `/bin/bash -c`) names the command.
 */
export const startProcessRequestSchema = z
  .object({
    processKey: sandboxAgentProcessKeySchema,
    argv: z
      .array(z.string().refine((value) => !value.includes('\0')))
      .min(1)
      .optional(),
    shell: z
      .string()
      .refine((value) => !value.includes('\0'))
      .optional(),
    envs: sandboxAgentEnvironmentSchema,
    cwd: sandboxAgentPathSchema.optional(),
    user: sandboxAgentProcessUserSchema,
    timeoutMs: z.number().int().positive().max(SANDBOX_AGENT_MAX_TIMEOUT_MS),
    maxOutputBytes: z.number().int().positive().max(SANDBOX_AGENT_MAX_OUTPUT_BYTES),
    verifyCli: sandboxAgentCliVerificationSchema.optional(),
    /**
     * When the command's leader exits (or is stopped), also kill every process it started,
     * including ones that left its session, before reporting `exit`. Session commands set it, to
     * settle like E2B's namespace-launched session commands.
     */
    reapDescendants: z.boolean().optional(),
  })
  .refine((request) => (request.argv === undefined) !== (request.shell === undefined), {
    message: 'Exactly one of argv or shell is required',
  })

export type StartProcessRequest = z.infer<typeof startProcessRequestSchema>

/**
 * Why a process was refused before it started. A rejection is a receipt that nothing ran:
 * `cli_stale` (an artifact no longer matches), `cli_check_failed` (the check could not finish),
 * `cancelled` (a signal arrived before launch), `spawn_failed` (the OS refused the exec).
 */
const SANDBOX_AGENT_REJECTION_REASONS = [
  'cli_stale',
  'cli_check_failed',
  'cancelled',
  'spawn_failed',
] as const

export type SandboxAgentRejectionReason = (typeof SANDBOX_AGENT_REJECTION_REASONS)[number]

const seqSchema = z.number().int().nonnegative()

/**
 * One NDJSON line of a process event stream. Every event but `heartbeat` carries a monotonic
 * `seq` starting at 0, which `GET .../events?from=` resumes from. A stream ends after `exit` or
 * `rejected`, which are mutually exclusive and final.
 */
export const processEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('started'), seq: seqSchema, pid: z.number().int().positive() }),
  z.object({ type: z.literal('stdout'), seq: seqSchema, data: z.string() }),
  z.object({ type: z.literal('stderr'), seq: seqSchema, data: z.string() }),
  z.object({
    type: z.literal('exit'),
    seq: seqSchema,
    exitCode: z.number().int(),
    timedOut: z.boolean().optional(),
    outputLimitExceeded: z.boolean().optional(),
    /** The sandbox's lifetime ended the process: a provider limit, not the program's outcome. */
    lifetimeExpired: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('rejected'),
    seq: seqSchema,
    reason: z.enum(SANDBOX_AGENT_REJECTION_REASONS),
    message: z.string().optional(),
  }),
  z.object({ type: z.literal('heartbeat') }),
])

export type ProcessEvent = z.infer<typeof processEventSchema>

/**
 * `POST /v1/processes/{processKey}/signal`. The signal reaches the whole process group, or
 * cancels a launch still verifying its CLI. Answers `{ delivered }`, false once the process has
 * finished. A key no start has named yet is tombstoned: a later start with it is refused as
 * `cancelled`, so a Stop that overtakes its start still prevents the run.
 */
export const signalProcessRequestSchema = z.object({
  signal: z.enum(['SIGTERM', 'SIGKILL']),
})

/**
 * `POST /v1/lifetime`: keep the sandbox alive at least `ttlMs` from when the agent receives it.
 * Relative, so the caller's and the pod's clocks never have to agree. A request never shortens
 * an existing deadline, and none reaches past the sandbox's 24-hour ceiling.
 */
export const lifetimeRequestSchema = z.object({
  ttlMs: z.number().int().positive().max(SANDBOX_AGENT_MAX_TIMEOUT_MS),
})

/** Milliseconds left on the deadline in force after the request, by the agent's clock. */
export const lifetimeResponseSchema = z.object({
  remainingMs: z.number().int().nonnegative(),
})

/**
 * `POST /v1/network-gate`. `dial` has a latched agent send `nonce` to each target and answer once
 * every attempt has ended; `open` unlatches it for good. With neither, it only reports the state.
 */
export const networkGateRequestSchema = z.object({
  dial: z
    .object({
      nonce: z.string().regex(SANDBOX_NETWORK_GATE_NONCE),
      targets: z
        .array(
          z.object({
            host: z.union([z.ipv4(), z.ipv6()]),
            port: z.number().int().min(1).max(65_535),
          })
        )
        .max(4),
    })
    .optional(),
  open: z.literal(true).optional(),
})

export type NetworkGateRequest = z.infer<typeof networkGateRequestSchema>

/** Whether the gate is open: always true for an agent that did not start latched. */
export const networkGateResponseSchema = z.object({ open: z.boolean() })

/** `GET /v1/files/stat`. Symlinks are followed; `other` is a FIFO, socket, or device. */
export const fileStatResponseSchema = z.object({
  size: z.number().int().nonnegative(),
  kind: z.enum(['file', 'directory', 'other']),
})

export type FileStatResponse = z.infer<typeof fileStatResponseSchema>

/**
 * `GET /v1/files/list`. Every file route runs as the sandbox user, in the agent's unprivileged
 * file worker (matching E2B's files API), so the kernel's permission checks apply to every path
 * component and new files and parents are owned by that user. `depth` counts path segments below
 * the listed directory: `a/b/leaf.txt` is depth 3.
 */
export const listFilesQuerySchema = z.object({
  path: sandboxAgentFilePathSchema,
  depth: z.coerce.number().int().min(1).max(SANDBOX_AGENT_MAX_LIST_DEPTH).default(1),
})

/**
 * One listed entry, with its absolute path. Symlinks are followed and reported as what they
 * resolve to; dangling links and non-regular, non-directory entries are omitted. A directory's
 * `size` is 0.
 */
export const directoryEntrySchema = z.object({
  path: z.string(),
  kind: z.enum(['file', 'directory']),
  size: z.number().int().nonnegative(),
})

export const listFilesResponseSchema = z.object({
  entries: z.array(directoryEntrySchema),
})

export type ListFilesResponse = z.infer<typeof listFilesResponseSchema>

/** `GET /v1/files`. Without `maxBytes` the read is unbounded (session snapshots stream it). */
export const readFileQuerySchema = z.object({
  path: sandboxAgentFilePathSchema,
  maxBytes: z.coerce.number().int().nonnegative().optional(),
})

/** `PUT /v1/files`, `DELETE /v1/files`, and `GET /v1/files/stat`. */
export const pathQuerySchema = z.object({ path: sandboxAgentFilePathSchema })

export const healthzResponseSchema = z.object({
  ok: z.literal(true),
  protocol: z.literal(SANDBOX_AGENT_PROTOCOL_VERSION),
  agentVersion: z.string(),
})

export type HealthzResponse = z.infer<typeof healthzResponseSchema>
