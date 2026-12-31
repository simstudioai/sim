import type { OrganizationUseCaseContext } from '@/lib/core/application/authorized-organization-use-case'
import { requireOrganizationSearchAvailable } from '@/lib/knowledge/access/availability'

export interface OrganizationInput {
  organizationId: string
}

/** The import comes with Sim Search and is refused wherever that is off. */
export const requireEnabled = <I extends OrganizationInput>({
  input,
}: OrganizationUseCaseContext<I>) => requireOrganizationSearchAvailable(input.organizationId)
