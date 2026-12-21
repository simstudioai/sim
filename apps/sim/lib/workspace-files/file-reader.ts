import type { Principal } from '@sim/auth/principal'
import type { StorageContext } from '@/lib/uploads/shared/types'

/**
 * Names who a stored file is rendered for, or `null` for nobody. A page or generated document can
 * embed other workspace files; each is read as this principal, so a render never holds a file they
 * may not read. Called only when a render may have other files to read, since naming a run's
 * principal costs queries.
 */
export type FileReader = () => Principal | null | Promise<Principal | null>

/** Whether `principal` stands in for someone Sim could not identify, or for nobody at all. */
function isStandIn(principal: Principal): boolean {
  if (principal.kind === 'system') return true
  if (principal.kind !== 'delegated') return false
  if (principal.serviceId === 'copilot') return !principal.userIsActing
  const startedBy =
    principal.serviceId === 'executor' ? principal.delegationContext?.principal : undefined
  return startedBy !== undefined && isStandIn(startedBy)
}

/**
 * Who the files embedded in a file stored under `context` are read as. A workspace file's embeds
 * are read with whatever authority the reader has there. Any other file's, such as a run's own, are
 * read only as a caller Sim identified.
 */
export function embeddedFileReader(context: StorageContext, reader: FileReader): FileReader {
  if (context === 'workspace') return reader
  return async () => {
    const principal = await reader()
    return principal && !isStandIn(principal) ? principal : null
  }
}
