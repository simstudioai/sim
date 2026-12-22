import { createLogger } from '@sim/logger'
import { isRecordLike } from '@sim/utils/object'
import type { BetterAuthPlugin } from 'better-auth'
import { createAuthMiddleware } from 'better-auth/api'
import { isSignInProviderAllowed } from '@/lib/auth/constants'
import { recordAuthenticationAudit } from '@/lib/auth/lifecycle-audit'

const logger = createLogger('OAuthAttemptPurpose')

type OAuthAttemptPurpose = 'sign-in' | 'connect'

/** The endpoints that start an attempt; one started anywhere else has no purpose and is refused. */
const PURPOSE_BY_START_PATH: ReadonlyMap<string, OAuthAttemptPurpose> = new Map([
  ['/sign-in/social', 'sign-in'],
  ['/sign-in/sso', 'sign-in'],
  ['/oauth2/link', 'connect'],
])

/** The purpose each callback finishes, by the path its endpoint declares. */
const PURPOSE_BY_CALLBACK_PATH: ReadonlyMap<string, OAuthAttemptPurpose> = new Map([
  ['/callback/:id', 'sign-in'],
  ['/sso/callback', 'sign-in'],
  ['/sso/callback/:providerId', 'sign-in'],
  ['/oauth2/callback/:providerId', 'connect'],
])

/** Better Auth's state page code, which `/oauth-error` explains as a link that is no longer active. */
const REFUSED_ERROR_CODE = 'state_mismatch'

/** Reads a verification record's value as saved OAuth state; other verification records are null. */
function parseOAuthState(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'string') return null
  try {
    const state: unknown = JSON.parse(value)
    return isRecordLike(state) && typeof state.oauthState === 'string' ? state : null
  } catch {
    return null
  }
}

/**
 * Makes an OAuth attempt finish only at the kind of callback it was started for: connecting an app
 * at a connected app's callback, signing in at a sign-in provider's or SSO callback.
 *
 * The purpose is written as the state is saved, from the endpoint that started the attempt, so it
 * replaces anything the request put in the state. The callback is checked before Better Auth reads
 * the state or calls the provider. State saved without a purpose is refused.
 *
 * This relies on Better Auth keeping OAuth state in the database (its default when it has one),
 * because the purpose is written and read on the `verification` record.
 */
export function oauthAttemptPurposePlugin() {
  return {
    id: 'sim-oauth-attempt-purpose',
    init: () => ({
      options: {
        databaseHooks: {
          verification: {
            create: {
              before: async (record, context) => {
                const state = parseOAuthState(record.value)
                if (!state) return
                const purpose = PURPOSE_BY_START_PATH.get(context?.path ?? '')
                return { data: { value: JSON.stringify({ ...state, purpose }) } }
              },
            },
          },
        },
      },
    }),
    hooks: {
      before: [
        {
          matcher: ({ path }) => path !== undefined && PURPOSE_BY_CALLBACK_PATH.has(path),
          handler: createAuthMiddleware(async (ctx) => {
            const stateId: unknown = ctx.query?.state
            /** Better Auth refuses a callback without state itself. */
            if (typeof stateId !== 'string' || !stateId) return
            const record = await ctx.context.internalAdapter.findVerificationValue(stateId)
            /** Expired, already used or never issued: also Better Auth's own refusal. */
            if (!record) return

            const state = parseOAuthState(record.value)
            const expected = PURPOSE_BY_CALLBACK_PATH.get(ctx.path)
            /** Only sign-in providers finish here; a connected app has its own callback. */
            const isServedHere =
              ctx.path !== '/callback/:id' || isSignInProviderAllowed(ctx.params?.id)
            if (state?.purpose === expected && isServedHere) return

            logger.warn('Refused an OAuth callback that does not match how its attempt started', {
              expected,
              recorded: state?.purpose,
              providerId: ctx.params?.providerId ?? ctx.params?.id,
            })
            const errorURL =
              typeof state?.errorURL === 'string'
                ? state.errorURL
                : (ctx.context.options.onAPIError?.errorURL ?? `${ctx.context.baseURL}/error`)
            const location = `${errorURL}${errorURL.includes('?') ? '&' : '?'}error=${REFUSED_ERROR_CODE}`
            await recordAuthenticationAudit({
              path: ctx.path,
              providerId: ctx.params?.providerId ?? ctx.params?.id,
              redirectLocation: location,
              request: ctx.request,
            })
            throw ctx.redirect(location)
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin
}
