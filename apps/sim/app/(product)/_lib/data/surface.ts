import 'server-only'
import { cache } from 'react'
import { createLogger } from '@sim/logger'
import { getOrganizationSurfaceContract } from '@/lib/api/contracts/organization'
import { OrganizationMembershipNotFoundError } from '@/lib/core/application/organization-authorization'
import {
  OrganizationNotFoundError,
  readOrganizationSurface as readOrganizationSurfaceUseCase,
} from '@/lib/organizations/application/surface'
import { organizationSurfaceSettingsNavigation } from '@/lib/organizations/settings-sections'
import type { PlatformOrganization } from '@/app/(product)/_lib/data/organization-model'
import { asRouteResponse, readSessionViewer } from '@/app/(product)/_lib/data/server-read'
import { readShellOrganizationId } from '@/app/(product)/_lib/data/shell-scope'

const logger = createLogger('PlatformSurface')

type OrganizationSurfaceResult =
  | { status: 'ok'; organization: PlatformOrganization }
  /** `retired`: the organization no longer exists, rather than excluding the viewer. */
  | { status: 'denied'; retired: boolean }
  | { status: 'unauthenticated' | 'unavailable' }

/**
 * The viewer's surface in `organizationId`, shared by the layout and every page under it in one
 * request. An organization the viewer does not belong to, or one that no longer exists, is `denied`. `unavailable` is a failed
 * read, which must never render as an empty organization.
 */
const readSurfaceIn = cache(
  async (organizationId: string | undefined): Promise<OrganizationSurfaceResult> => {
    try {
      const viewer = await readSessionViewer()
      if (!viewer) return { status: 'unauthenticated' }
      const surface = await asRouteResponse(
        getOrganizationSurfaceContract,
        await readOrganizationSurfaceUseCase.execute({
          principal: viewer.principal,
          input: { organizationId },
        })
      )
      return {
        status: 'ok',
        organization: { ...surface, routePrefix: `/o/${surface.organization.id}` },
      }
    } catch (error) {
      if (error instanceof OrganizationMembershipNotFoundError)
        return { status: 'denied', retired: error instanceof OrganizationNotFoundError }
      logger.error('Could not read the organization surface', { error })
      return { status: 'unavailable' }
    }
  }
)

/**
 * The viewer's surface in `organizationId`, or, when none is named, in the organization this
 * request's shell belongs to (`readShellOrganizationId`), else in the one they land in.
 */
export async function readOrganizationSurface(
  organizationId?: string
): Promise<OrganizationSurfaceResult> {
  return readSurfaceIn(organizationId ?? (await readShellOrganizationId()))
}

/** The viewer's surface in the organization they land in, whatever this request's shell names. */
export function readLandingOrganizationSurface(): Promise<OrganizationSurfaceResult> {
  return readSurfaceIn(undefined)
}

/** The Settings sections a surface offers, by the rule the surface read applies to a live one. */
export function surfaceSettingsSections(
  surface: Omit<PlatformOrganization, 'settingsSections'>
): string[] {
  return organizationSurfaceSettingsNavigation(
    surface.viewer.isAdmin,
    surface.settingsFeatures,
    {
      connectedAccounts: surface.connectedAccountsAvailable,
      search: surface.searchAccess.memberScoped,
      meetings: surface.navFlags.meetings,
      knowledgeGraphs: surface.featureFlags['mothership-memory-spaces'],
    },
    surface.navFlags.platformAdmin
  )
}
