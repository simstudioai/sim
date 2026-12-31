import { isRecordLike, toArray, toRecord } from '@sim/utils/object'
import type { Session } from 'electron'

const TIMEOUT_MS = 5_000

/** An organization the person belongs to. */
export interface Organization {
  id: string
  name: string
}

async function read(session: Session, url: string): Promise<unknown> {
  try {
    const response = await session.fetch(url, {
      headers: { accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    return response.ok ? await response.json() : null
  } catch {
    return null
  }
}

/** The organizations the person belongs to; none when they cannot be read. */
export async function readOrganizations(session: Session, origin: string): Promise<Organization[]> {
  return toArray(await read(session, `${origin}/api/auth/organization/list`)).flatMap((value) =>
    isRecordLike(value) && typeof value.id === 'string' && typeof value.name === 'string'
      ? [{ id: value.id, name: value.name }]
      : []
  )
}

/**
 * The organization a workspace belongs to, or null when the person is not in it. Throws when that
 * cannot be found out, so that no meeting is recorded into an organization taken for it.
 */
export async function readWorkspaceOrganizationId(
  session: Session,
  origin: string,
  workspaceId: string
): Promise<string | null> {
  const response = await session.fetch(
    `${origin}/api/workspaces/${encodeURIComponent(workspaceId)}/host-context`,
    {
      headers: { accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }
  )
  if (response.status === 403 || response.status === 404) return null
  if (!response.ok) throw new Error(`Could not read the workspace (${response.status})`)
  const context = toRecord(await response.json())
  const { hostOrganizationId, viewer } = context
  return typeof hostOrganizationId === 'string' &&
    toRecord(viewer).isHostOrganizationMember === true
    ? hostOrganizationId
    : null
}
