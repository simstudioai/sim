import { GleanUnreadableError } from '@/lib/glean/errors'
import {
  type GleanImportSource,
  GleanPermissionError,
  GleanRegistrationError,
  GleanSignInChangedError,
  GleanSignInError,
} from '@/lib/glean/import/source'
import { createGleanSession } from '@/lib/glean/session'
import type { GleanTokens } from '@/lib/glean/token'
import {
  createGleanTokenSource,
  GleanRegistrationRejectedError,
  GleanSignInRequiredError,
  type GleanToken,
  isGleanRegistered,
  loadOwnGleanGrant,
} from '@/lib/glean/token-source'

/** Puts the sign-in's lasting answers in the import's terms. Anything else may pass. */
async function inImportTerms<T>(token: Promise<T>): Promise<T> {
  try {
    return await token
  } catch (error) {
    if (error instanceof GleanSignInRequiredError) throw new GleanSignInError(error.reason)
    if (error instanceof GleanRegistrationRejectedError) throw new GleanRegistrationError()
    throw error
  }
}

/** Glean as the import reads it: through each person's own sign-in, and the connector. */
export const signedInGlean: GleanImportSource = {
  isRegistered: isGleanRegistered,

  async connection(person) {
    try {
      await loadOwnGleanGrant(person, 'mcp')
      return 'connected'
    } catch (error) {
      if (error instanceof GleanSignInRequiredError) return error.reason
      throw error
    }
  },

  async open(actor, signal) {
    const source = createGleanTokenSource(actor)
    const { backendOrigin, signedInAt } = await inImportTerms(source.getToken('mcp', signal))
    /** A session asks whose Glean it is once, so it is never carried on with another sign-in. */
    const ofSameSignIn = async (asked: Promise<GleanToken>): Promise<GleanToken> => {
      const token = await inImportTerms(asked)
      if (token.signedInAt.getTime() !== signedInAt.getTime()) throw new GleanSignInChangedError()
      return token
    }
    const tokens: GleanTokens = {
      getToken: (...args) => ofSameSignIn(source.getToken(...args)),
      refreshToken: (...args) => ofSameSignIn(source.refreshToken(...args)),
    }
    const { probe, close, ...session } = createGleanSession({
      tokens,
      userId: actor.userId,
      signal,
      scope: actor.scope ?? 'person',
    })
    return {
      host: new URL(backendOrigin).host,
      close,
      session: {
        ...session,
        async probe() {
          try {
            return await probe()
          } catch (error) {
            if (!(error instanceof GleanUnreadableError)) throw error
            /** A sign-in without the scope everything needs is put right by signing in again. */
            if (error.reason === 'missing_scope') throw new GleanSignInError('needs_reauth')
            /** A tool the server does not offer is the Glean admin's to turn on. */
            if (error.reason === 'toolset_disabled') throw new GleanPermissionError()
            throw error
          }
        },
      },
    }
  },
}
