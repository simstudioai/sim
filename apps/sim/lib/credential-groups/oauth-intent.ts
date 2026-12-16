import { z } from 'zod'

/** Keeps a connection card's create/reconnect intent intact through provider authorization. */
export const credentialGroupConnectionIntentSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('create') }).strict(),
  z.object({ kind: z.literal('reconnect'), credentialId: z.string().min(1).max(128) }).strict(),
])
export type CredentialGroupConnectionIntent = z.infer<typeof credentialGroupConnectionIntentSchema>

/**
 * The pages that send a person into enrollment OAuth through a link, as the start route's `origin`
 * names them; the callback returns the person to the page they came from.
 */
export const CREDENTIAL_GROUP_LINK_OAUTH_ORIGINS = ['search', 'accounts', 'connect'] as const

export type CredentialGroupLinkOAuthOrigin = (typeof CREDENTIAL_GROUP_LINK_OAUTH_ORIGINS)[number]
