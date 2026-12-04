/**
 * Canonical entry point for everything integrations-related, so the workspace
 * integrations surfaces share one data shape and set of helpers.
 *
 * `INTEGRATIONS` is the serialized projection of `BlockConfig` written by
 * `scripts/generate-docs.ts` whenever a block changes.
 *
 * Deliberately free of `@/blocks` value imports: client components import this
 * barrel, so anything here that reaches `blocks/registry-maps` would ship all
 * the block configs and the tool registry with them. Type-only imports are
 * fine — they erase.
 */

import integrationsJson from '@sim/deployment-config/integrations.json'
import type { Integration } from '@/lib/integrations/types'

/** All integrations surfaced in the catalog, ordered by `scripts/generate-docs.ts`. */
export const INTEGRATIONS: readonly Integration[] =
  integrationsJson.integrations as readonly Integration[]

export {
  type CredentialDisplay,
  resolveCredentialDisplay,
} from '@/lib/integrations/credential-display'
export { blockTypeToIconMap } from '@/lib/integrations/icon-mapping'
export {
  type OAuthServiceMatch,
  resolveOAuthServiceForIntegration,
  resolveOAuthServiceForSlug,
} from '@/lib/integrations/oauth-service'
export type { AuthType, Integration } from '@/lib/integrations/types'
export type { BlockMeta, BlockTemplate } from '@/blocks/types'
export { formatIntegrationType } from '@/blocks/types'
