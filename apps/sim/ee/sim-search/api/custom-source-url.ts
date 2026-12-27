import { getBaseUrl } from '@/lib/core/utils/urls'
import { organizationRoutes } from '@/lib/navigation/paths'

/** The source's settings page, the one place its admin can connect an account. */
export function customSearchSourceWebUrl(organizationId: string, sourceId: string): string {
  return `${getBaseUrl()}${organizationRoutes(organizationId).customSource(sourceId)}`
}
