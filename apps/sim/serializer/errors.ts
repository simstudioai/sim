import { UserFailure } from '@/lib/core/errors/user-failure'

/**
 * A block the author left without a value it requires, refused before execution starts.
 *
 * When an account field is among them, the message says how to fix it. It does not say the
 * account was disconnected: disconnecting blanks the field, which then reads exactly like one
 * that was never set.
 */
export class MissingRequiredFieldsError extends UserFailure {
  constructor(blockName: string, missingFields: string[], missingCredentialFields: string[] = []) {
    const fix =
      missingCredentialFields.length > 0
        ? `. Connect an account for ${missingCredentialFields.join(', ')}, and redeploy the workflow if it is deployed.`
        : ''
    super(`${blockName} is missing required fields: ${missingFields.join(', ')}${fix}`)
  }
}
