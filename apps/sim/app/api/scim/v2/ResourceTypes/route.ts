import { resourceTypes } from '@/ee/scim/lib/protocol/discovery'
import { toListResponse } from '@/ee/scim/lib/protocol/resources'
import { defineScimDiscoveryRoute } from '@/ee/scim/lib/scim-route'

export const GET = defineScimDiscoveryRoute((baseUrl) =>
  toListResponse(resourceTypes(baseUrl), resourceTypes(baseUrl).length, 1)
)
