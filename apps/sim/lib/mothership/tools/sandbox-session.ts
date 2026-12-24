import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { DelegatedPrincipal, OrganizationDelegatedPrincipal } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import { generateId } from '@sim/utils/id'
import { toRecord } from '@sim/utils/object'
import { CLI_HOST_ENV, MOTHERSHIP_CLI_HOST } from 'sim/host'
import { env } from '@/lib/core/config/env'
import { getSafeErrorDiagnostics } from '@/lib/core/errors/diagnostics'
import { encryptSecret } from '@/lib/core/security/encryption'
import { getBaseUrl } from '@/lib/core/utils/urls'
import {
  type DurableSecretProvenance,
  EXACT_EMPTY_DURABLE_SECRET_PROVENANCE,
} from '@/lib/execution/durable-secret-provenance'
import type { SandboxSessionRequest } from '@/lib/execution/remote-sandbox/types'
import {
  COPILOT_APPLICATION_DELEGATION_TTL_MS,
  createTrustedCopilotPrincipal,
  createTrustedOrganizationCopilotPrincipal,
} from '@/lib/mothership/auth/application-delegation'
import { computeEntitlements } from '@/lib/mothership/entitlements'
import { WorkbenchBootstrap } from '@/lib/mothership/generated/workbench'
import { mothershipRequestHeaders } from '@/lib/mothership/request/headers'
import { fetchWorker } from '@/lib/mothership/request/worker/fetch'
import { getMothershipBaseURL } from '@/lib/mothership/server/agent-url'
import {
  activeSandboxChatOwner,
  activeSandboxFileOwnerProtocol,
  activeSandboxWorkspaceFileCopy,
  sandboxResourceEndpoint,
} from '@/lib/mothership/tools/sandbox-resources'
import { getSimConnection } from '@/lib/mothership/transport/connection'
import {
  containsResolvedSecret,
  createResolvedSecretMatcher,
  type ResolvedSecretMatcher,
} from '@/executor/utils/resolved-secret-content-projection'

const logger = createLogger('MothershipSandboxSession')

/** Scans parsed sandbox JSON without copying the payload or consuming the call stack. */
function containsSessionCredential(value: unknown, matcher: ResolvedSecretMatcher): boolean {
  function* fields(record: Record<string, unknown>): Generator<unknown> {
    for (const key in record) {
      if (!Object.hasOwn(record, key)) continue
      yield key
      yield record[key]
    }
  }

  const pending: Iterator<unknown>[] = [[value].values()]
  while (pending.length > 0) {
    const next = pending[pending.length - 1].next()
    if (next.done) {
      pending.pop()
      continue
    }
    const current = next.value
    if (typeof current === 'string') {
      if (containsResolvedSecret(current, matcher)) return true
    } else if (Array.isArray(current)) {
      pending.push(current.values())
    } else if (current !== null && typeof current === 'object') {
      pending.push(fields(toRecord(current)))
    }
  }
  return false
}

/** Public runtime and private bootstrap share an immutable release directory. */
async function workbenchCli(
  userId: string,
  signal?: AbortSignal
): Promise<NonNullable<SandboxSessionRequest['cli']>> {
  const cwd = process.cwd()
  const path = resolve(
    cwd,
    cwd.endsWith('/apps/sim')
      ? '../../packages/sim-cli/dist/runtime.js'
      : 'packages/sim-cli/dist/runtime.js'
  )
  signal?.throwIfAborted()
  const runtime = await readFile(path, 'utf8')
  const baseURL =
    activeSandboxChatOwner()?.mothershipBaseURL ?? (await getMothershipBaseURL({ userId }))
  const deadline = AbortSignal.timeout(15_000)
  const response = await fetchWorker(`${baseURL}/api/workbench/bootstrap`, {
    headers: mothershipRequestHeaders(),
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    spanName: 'sim → worker /api/workbench/bootstrap',
    operation: 'workbench_bootstrap',
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error('Mothership workbench bootstrap is unavailable')
  }
  const { entrypoint } = WorkbenchBootstrap.parse(await response.json())
  signal?.throwIfAborted()
  const digest = createHash('sha256')
    .update(JSON.stringify([runtime, entrypoint]))
    .digest('hex')
  const directory = `/home/user/.sim-cli/${digest}`
  return {
    path: `${directory}/cli.mjs`,
    content: entrypoint,
    runtime: { path: `${directory}/runtime.mjs`, content: runtime },
  }
}

type ExecutionPrincipal = DelegatedPrincipal | OrganizationDelegatedPrincipal

/**
 * The execution's own Copilot delegation, re-scoped from the Function audience to the
 * `sim:workspaces` audience the availability use cases accept. Same actor, chat and delegation,
 * never a longer lifetime; any other service keeps its principal and is refused there.
 */
function workspacesDelegation(principal: ExecutionPrincipal): ExecutionPrincipal | null {
  if (principal.serviceId !== 'copilot') return null
  const options = {
    audience: 'sim:workspaces',
    ttlMs: Math.max(
      1,
      Math.min(COPILOT_APPLICATION_DELEGATION_TTL_MS, principal.expiresAt.getTime() - Date.now())
    ),
  }
  const chatId = principal.resourceScope?.chatId
  if (principal.kind === 'organization_delegated') {
    if (!chatId) return null
    return createTrustedOrganizationCopilotPrincipal(
      {
        userId: principal.subjectUserId,
        userIsActing: principal.userIsActing,
        organizationId: principal.organizationId,
        chatId,
        delegationId: principal.delegationId,
      },
      options
    )
  }
  return createTrustedCopilotPrincipal(
    {
      userId: principal.subjectUserId,
      userIsActing: principal.userIsActing,
      workspaceId: principal.workspaceId,
      delegationId: principal.delegationId,
      chatId,
      executionId: principal.resourceScope?.executionId,
    },
    options
  )
}

/**
 * The owner's entitlements, read fresh for each execution, for the workbench CLI's
 * `SIM_ENTITLEMENTS`. Visibility only: each gated use case re-checks its flag, so a
 * failed read hides the gated commands rather than failing the execution.
 */
async function sandboxEntitlements(args: {
  principal: ExecutionPrincipal
  workspaceId?: string
  organizationId?: string
}): Promise<string> {
  try {
    const principal = workspacesDelegation(args.principal)
    if (!principal) return ''
    const { workspaceId, organizationId } = args
    return (await computeEntitlements({ principal, workspaceId, organizationId })).join(',')
  } catch (error) {
    logger.warn('Session sandbox entitlements unavailable', {
      workspaceId: args.workspaceId,
      organizationId: args.organizationId,
      error: getSafeErrorDiagnostics(error),
    })
    return ''
  }
}

/**
 * Builds the session request for a Mothership chat's persistent sandbox: the
 * per-chat identity, the sim-CLI bootstrap, and the CLI's headless auth
 * environment (`SIM_API_KEY`/`SIM_WORKSPACE`/`SIM_ENDPOINT`, the CLI's
 * documented CI path), `SIM_CLI_HOST` so the CLI gives its chat primer and help,
 * plus the owner's `SIM_ENTITLEMENTS` so entitlement-gated CLI commands are visible. Only an opaque callback credential enters the workbench;
 * the active tool lease resolves the real user credential on the server. The
 * opaque credential cannot authenticate directly to ordinary v2 routes.
 *
 * Both failure modes degrade rather than fail the execution: without a token or
 * a reachable endpoint the sandbox still persists — only `sim` inside it is
 * unauthenticated.
 */
export async function buildMothershipSandboxSession(args: {
  sessionKey: string
  workspaceId?: string
  organizationId?: string
  userId: string
  principal: ExecutionPrincipal
  signal?: AbortSignal
}): Promise<SandboxSessionRequest> {
  args.signal?.throwIfAborted()
  if (getSimConnection().mode === 'checkpoint') return { key: args.sessionKey }
  const cli = await workbenchCli(args.userId, args.signal)
  let cliEnvs: Record<string, string> | undefined
  let outputProvenance: SandboxSessionRequest['outputProvenance']
  try {
    const apiKey = `mothership-sandbox:${generateId()}`
    const endpoint = env.MOTHERSHIP_SANDBOX_CLI_ENDPOINT?.trim() || getBaseUrl()
    const [scopedEndpoint, entitlements] = await Promise.all([
      sandboxResourceEndpoint(endpoint, args, apiKey),
      sandboxEntitlements(args),
    ])
    if (scopedEndpoint !== endpoint) {
      const provenance: DurableSecretProvenance = {
        status: 'exact',
        entries: [
          {
            name: 'SIM_API_KEY',
            encryptedValue: (await encryptSecret(apiKey)).encrypted,
            sourceUserId: args.userId,
            ...(args.workspaceId ? { sourceWorkspaceId: args.workspaceId } : {}),
          },
        ],
      }
      const matcher = createResolvedSecretMatcher([{ plaintext: apiKey, replacement: '' }])
      outputProvenance = (value) =>
        matcher && containsSessionCredential(value, matcher)
          ? provenance
          : EXACT_EMPTY_DURABLE_SECRET_PROVENANCE
      cliEnvs = {
        SIM_API_KEY: apiKey,
        ...(args.organizationId
          ? { SIM_ORGANIZATION_ID: args.organizationId }
          : { SIM_WORKSPACE: args.workspaceId! }),
        SIM_ENDPOINT: scopedEndpoint,
        [CLI_HOST_ENV]: MOTHERSHIP_CLI_HOST,
        ...(activeSandboxFileOwnerProtocol() === 1 ? { SIM_FILE_OWNER_PROTOCOL: '1' } : {}),
        ...(activeSandboxWorkspaceFileCopy() ? { SIM_WORKSPACE_FILE_COPY: '1' } : {}),
        ...(entitlements ? { SIM_ENTITLEMENTS: entitlements } : {}),
      }
    }
  } catch (error) {
    logger.warn('Session sandbox CLI environment unavailable', {
      workspaceId: args.workspaceId,
      error: getSafeErrorDiagnostics(error),
    })
  }
  return {
    key: args.sessionKey,
    cli,
    ...(cliEnvs ? { envs: cliEnvs, outputProvenance } : {}),
  }
}
