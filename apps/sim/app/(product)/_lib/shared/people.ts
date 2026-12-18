import type {
  ChartBranch as ContractChartBranch,
  PeopleGraph as ContractPeopleGraph,
  Person as ContractPerson,
  PersonSummary as ContractPersonSummary,
} from '@/lib/api/contracts/people'
import type { PeopleSyncConfig } from '@/lib/api/contracts/people-sync'

export type ChartBranch = ContractChartBranch
export type PeopleGraph = ContractPeopleGraph
export type Person = ContractPerson
export type PersonSummary = ContractPersonSummary

export const SYNC_SOURCE_NAMES: Record<PeopleSyncConfig['source'], string> = {
  okta: 'Okta',
  entra: 'Microsoft Entra ID',
  scim: 'SCIM provisioning',
}

export function personHref(peoplePath: string, memberId: string, originQuery = ''): string {
  return `${peoplePath}/${encodeURIComponent(memberId)}${originQuery}`
}
