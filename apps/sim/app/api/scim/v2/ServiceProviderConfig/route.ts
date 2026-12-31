import { serviceProviderConfig } from '@/ee/scim/lib/protocol/discovery'
import { defineScimDiscoveryRoute } from '@/ee/scim/lib/scim-route'

/** Unauthenticated by design: a provider negotiates before it holds a credential. */
export const GET = defineScimDiscoveryRoute((baseUrl) => serviceProviderConfig(baseUrl))
