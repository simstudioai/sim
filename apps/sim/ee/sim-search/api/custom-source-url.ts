import { getBaseUrl } from '@/lib/core/utils/urls'
import { organizationRoutes } from '@/lib/navigation/paths'

/** Where members connect their own accounts. The settings page of a source opens only for admins. */
export function accountsWebUrl(organizationId: string): string {
  return `${getBaseUrl()}${organizationRoutes(organizationId).integrations}`
}

/** The source's settings page, the one place its admin can connect an account. */
export function customSearchSourceWebUrl(organizationId: string, sourceId: string): string {
  return `${getBaseUrl()}${organizationRoutes(organizationId).customSource(sourceId)}`
}
