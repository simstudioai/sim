import type { GleanImportPerson } from '@/lib/glean/import/writer'
import type { GleanSession } from '@/lib/glean/types'

/** Where a person's own Glean sign-in stands. `not_registered` is the organization's to fix. */
export type GleanConnection = 'not_registered' | 'not_signed_in' | 'needs_reauth' | 'connected'

/** Everything the import knows about signing in to Glean and reading it. */
export interface GleanImportSource {
  /** Whether Glean is registered for the organization's members to sign in to. */
  isRegistered(organizationId: string): Promise<boolean>
  connection(person: GleanImportPerson): Promise<GleanConnection>
  /**
   * Opens the person's own Glean, and nobody else's.
   *
   * @throws {GleanSignInError} When they have to sign in first.
   * @throws {GleanRegistrationError} When the organization's registration no longer works.
   */
  open(
    person: GleanImportPerson,
    signal: AbortSignal
  ): Promise<{ session: GleanSession; host: string }>
  /** Ends every member's sign-in to the organization's Glean. Safe to repeat. */
  signOutEveryone(organizationId: string): Promise<void>
}

/** The person cannot be read until they, or an admin registering Glean, do something. */
export class GleanSignInError extends Error {
  constructor(readonly reason: Exclude<GleanConnection, 'connected'>) {
    super(`Glean sign-in is needed (${reason})`)
    this.name = 'GleanSignInError'
  }
}

/** The organization's registration no longer works with its Glean. Signing in again cannot help. */
export class GleanRegistrationError extends Error {
  constructor() {
    super("The organization's Glean registration needs attention")
    this.name = 'GleanRegistrationError'
  }
}
