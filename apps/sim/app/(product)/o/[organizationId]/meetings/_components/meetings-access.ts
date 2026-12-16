import 'server-only'
import { notFound } from 'next/navigation'
import type { PlatformOrganization } from '@/app/(product)/_lib/data/organization-model'
import { readOrganizationSurface } from '@/app/(product)/_lib/data/surface'

/**
 * The page gate, on the rule the sidebar uses to list Meetings (`navFlags.meetings`: the rollout
 * flag for this organization), so a saved link gets the same answer as the navigation. Every
 * meetings API checks the flag and the reader's access again. `null` means the shell layout has
 * already answered a surface failure.
 */
export async function requireMeetingsAccess(): Promise<PlatformOrganization | null> {
  const surface = await readOrganizationSurface()
  if (surface.status !== 'ok') return null
  if (!surface.organization.navFlags.meetings) notFound()
  return surface.organization
}
