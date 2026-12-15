export type { AccessRequestRecord as RequestRecord } from '@/lib/api/contracts/access-requests'
export {
  accessRequestsSettingsUrl,
  getAccessCatalogHref,
  getMyAccessRequestHref,
} from '@/ee/access-requests/lib/navigation'
export { getAccessRequestTargetKey } from '@/ee/access-requests/lib/targets'
export * from './queries'
