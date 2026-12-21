import type { SubBlockConfig } from '@/blocks/types'

/** Whether an `oauth-input` offers only service accounts for the block's selected operation. */
export function offersOnlyServiceAccounts(
  subBlock: Pick<SubBlockConfig, 'credentialKind' | 'serviceAccountOperations'>,
  operation: unknown
): boolean {
  return (
    subBlock.credentialKind === 'service-account' ||
    subBlock.serviceAccountOperations?.some((id) => id === operation) === true
  )
}
