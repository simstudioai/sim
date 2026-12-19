import { OAUTH_API_READ_SCOPE } from '@/lib/auth/oauth-provider'
import { withDelegatedApiScopes } from '@/lib/core/application/delegated-api-scopes'
import {
  normalizeSecretMountPolicy,
  type SecretMountPolicy,
  type TurnSecretAuthority,
} from '@/lib/mothership/secret-mount-policy'

/**
 * The secret authority a run's tool context grants. A context that names no secret actor acts for
 * its own user, as {@link TurnSecretAuthority} defaults it everywhere else.
 */
export function runSecretAuthority(context: {
  userId: string
  secretActorUserId?: string | null
  secretMountPolicy?: SecretMountPolicy
}): TurnSecretAuthority {
  return {
    secretActorUserId:
      context.secretActorUserId === undefined ? context.userId : context.secretActorUserId,
    secretMountPolicy: normalizeSecretMountPolicy(context.secretMountPolicy),
  }
}

/**
 * Whether the run's user is the person acting, so their access grants count. A run with a stand-in
 * user (an unattributed inbox message, a workflow block started by a schedule, webhook or API key)
 * never counts them, whoever the run is billed to.
 */
export function runHoldsGrants(context: {
  userId: string
  secretActorUserId?: string | null
  userIsActing?: boolean
}): boolean {
  return (
    context.userIsActing !== false &&
    runSecretAuthority(context).secretActorUserId === context.userId
  )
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
