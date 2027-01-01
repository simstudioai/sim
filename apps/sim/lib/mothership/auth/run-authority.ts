import type { Principal } from '@sim/auth/principal'
import { OAUTH_API_READ_SCOPE } from '@/lib/auth/oauth-provider'
import { copilotInvocationSecretAuthority } from '@/lib/core/application/copilot-workspace-invocation'
import { withDelegatedApiScopes } from '@/lib/core/application/delegated-api-scopes'
import {
  normalizeSecretMountPolicy,
  type SecretMountPolicy,
  type TurnSecretAuthority,
} from '@/lib/mothership/secret-mount-policy'

/**
 * The authority a run's tool context grants. A context that names no secret actor acts for its own
 * user, as {@link TurnSecretAuthority} defaults it everywhere else; one that does not say its user
 * is acting counts no grants.
 */
export function runSecretAuthority(context: {
  userId: string
  secretActorUserId?: string | null
  secretMountPolicy?: SecretMountPolicy
  userIsActing?: boolean
}): TurnSecretAuthority {
  return {
    secretActorUserId:
      context.secretActorUserId === undefined ? context.userId : context.secretActorUserId,
    secretMountPolicy: normalizeSecretMountPolicy(context.secretMountPolicy),
    userIsActing: context.userIsActing === true,
  }
}

/** Whether the run's user's access grants count: they are the person acting, not a stand-in. */
export function runHoldsGrants(context: Parameters<typeof runSecretAuthority>[0]): boolean {
  return runSecretAuthority(context).userIsActing
}

/**
 * Whether a run has no caller of its own: it answers someone outside the workspace, such as an
 * allowed inbox sender, and its user is a stand-in. Both conditions matter. A scheduled run's user
 * is not acting but stays its secret actor, and an Assistant turn has no secret actor but its
 * person is acting.
 */
export function runHasNoCaller(run: {
  secretActorUserId?: string | null
  userIsActing?: boolean
}): boolean {
  return run.secretActorUserId === null && !run.userIsActing
}

/**
 * {@link runHasNoCaller} for the run a principal was admitted for. False for any other principal,
 * including the one a Chat tool mints for itself: {@link runMayUseTool} refuses those tools instead,
 * so a tool added to its list must not read anything on the user's behalf through its own principal.
 */
export function principalHasNoCaller(principal: Principal): boolean {
  const authority = copilotInvocationSecretAuthority(principal)
  return authority !== undefined && runHasNoCaller(authority)
}

/**
 * The tools of a run with no caller. They read the workspace or Sim's docs, and their operations
 * hold the run to reads. Any other tool acts as the run's user, through their connections or on
 * their own data.
 */
const CALLERLESS_TOOLS: ReadonlySet<string> = new Set([
  'sim_cli',
  'search_docs',
  'open_resource',
  'dashboards',
  'tests',
  'changelog',
])

/** Whether a run may use a tool, called directly or as a service of its CLI. */
export function runMayUseTool(run: Parameters<typeof runHasNoCaller>[0], toolId: string): boolean {
  return !runHasNoCaller(run) || CALLERLESS_TOOLS.has(toolId)
}

/**
 * Runs `execute` with the reach of a run's caller. A run with no caller of its own, such as an
 * unattributed inbox message, reads but never writes: its subject is a stand-in, not the person
 * asking. The agent's CLI and code in its sandbox both enter Sim through here.
 */
export function withRunCallerScopes<T>(
  secretActorUserId: string | null | undefined,
  execute: () => T
): T {
  return secretActorUserId === null
    ? withDelegatedApiScopes([OAUTH_API_READ_SCOPE], execute)
    : execute()
}
