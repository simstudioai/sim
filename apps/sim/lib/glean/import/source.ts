import { GleanUnreadableError } from '@/lib/glean/errors'
import type { GleanImportActor } from '@/lib/glean/import/conditions'
import type { GleanWaitReason } from '@/lib/glean/import/ledger'
import type { GleanImportPerson } from '@/lib/glean/import/writer'
import type { GleanSession } from '@/lib/glean/types'
import { ConnectorSourceError } from '@/connectors/source-error'

/** Where a person's own Glean sign-in stands. `not_registered` is the organization's to fix. */
export type GleanConnection = 'not_registered' | 'not_signed_in' | 'needs_reauth' | 'connected'

export interface OpenGlean {
  session: GleanSession
  host: string
  close(): Promise<void>
}

/** Everything the import knows about signing in to Glean and reading it. */
export interface GleanImportSource {
  /** Whether Glean is registered for the organization's members to sign in to. */
  isRegistered(organizationId: string): Promise<boolean>
  connection(person: GleanImportPerson): Promise<GleanConnection>
  /**
   * Opens Glean with the person's own sign-in, and nobody else's. For the organization's import it
   * lists what everyone there can see, and otherwise the person's own. Whoever opens it closes it.
   *
   * @throws {GleanSignInError} When they have to sign in first.
   * @throws {GleanSignInChangedError} When they sign in again while it is open.
   * @throws {GleanRegistrationError} When the organization's registration no longer works.
   */
  open(actor: GleanImportActor, signal: AbortSignal): Promise<OpenGlean>
}

/** Something that ends a worker's hold on the whole run, whatever item it was on. */
export class GleanRunStoppedError extends Error {}

/** The person cannot be read until they, or an admin registering Glean, do something. */
export class GleanSignInError extends GleanRunStoppedError {
  constructor(readonly reason: Exclude<GleanConnection, 'connected'>) {
    super(`Glean sign-in is needed (${reason})`)
    this.name = 'GleanSignInError'
  }
}

/** They signed in again since Glean was opened, maybe as someone else. Opening it again tells. */
export class GleanSignInChangedError extends GleanRunStoppedError {
  constructor() {
    super('The Glean sign-in changed while it was in use')
    this.name = 'GleanSignInChangedError'
  }
}

/** The sign-in cannot read what the import is for, or their Glean does not offer it to Sim. */
export class GleanPermissionError extends GleanRunStoppedError {
  constructor() {
    super('The Glean sign-in cannot read what is to be imported')
    this.name = 'GleanPermissionError'
  }
}

/** The organization's registration no longer works with its Glean. Signing in again cannot help. */
export class GleanRegistrationError extends GleanRunStoppedError {
  constructor() {
    super("The organization's Glean registration needs attention")
    this.name = 'GleanRegistrationError'
  }
}

/** Why Glean could not be read just now, for a failure that may pass. */
export interface GleanTrouble {
  reason: GleanWaitReason
  /** Glean refused what it was asked, such as a cursor it no longer knows. */
  refused: boolean
  /** Glean's answer is not one Sim can use, and asking again gives the same one. */
  lasting: boolean
}

/** Glean's refusal of a sign-in it had taken until now. */
export function isSignInLost(error: unknown): boolean {
  return error instanceof ConnectorSourceError && error.category === 'authorization'
}

/** Tells a failure that may pass from one that stops the run, which is thrown. */
export function gleanTrouble(error: unknown): GleanTrouble {
  if (error instanceof GleanRunStoppedError) throw error
  if (isSignInLost(error)) throw new GleanSignInError('needs_reauth')
  const category = error instanceof ConnectorSourceError ? error.category : undefined
  return {
    reason: category === 'rate_limit' ? 'rate_limited' : 'glean_unavailable',
    refused: category === 'request_rejected',
    lasting: error instanceof GleanUnreadableError,
  }
}
