import { OAUTH_API_READ_SCOPE } from '@/lib/auth/oauth-provider'
import { withDelegatedApiScopes } from '@/lib/core/application/delegated-api-scopes'
import {
  normalizeSecretMountPolicy,
  type SecretMountPolicy,
  type TurnSecretAuthority,
} from '@/lib/mothership/secret-mount-policy'
import { type PersonSubject, turnSubject } from '@/lib/permission-groups/governed-subject'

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

/** The run's user as a permission subject, acting as {@link runHoldsGrants} says. */
export function runUserSubject(context: Parameters<typeof runSecretAuthority>[0]): PersonSubject {
  return turnSubject({ userId: context.userId, userIsActing: runHoldsGrants(context) })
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
