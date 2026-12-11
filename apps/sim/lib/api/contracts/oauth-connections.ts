import { z } from 'zod'
import { MAX_OAUTH_CODE_LENGTH, workspaceIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'

const oauthAccountSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
})
export type OAuthAccountSummary = z.output<typeof oauthAccountSummarySchema>

const oauthConnectionSchema = z.object({
  provider: z.string(),
  baseProvider: z.string(),
  featureType: z.string(),
  isConnected: z.boolean(),
  accounts: z.array(oauthAccountSummarySchema),
  lastConnected: z.string(),
  scopes: z.array(z.string()),
})
export type OAuthConnection = z.output<typeof oauthConnectionSchema>

const disconnectOAuthBodySchema = z.object({
  provider: z.string({ error: 'Provider is required' }).min(1, 'Provider is required'),
  providerId: z.string().optional(),
  accountId: z.string().optional(),
})

const firstQueryStringSchema = z
  .union([z.string(), z.array(z.string()).min(1)])
  .transform((value) => (Array.isArray(value) ? value[0] : value))

const connectedAccountsQuerySchema = z.object({
  provider: firstQueryStringSchema
    .transform((value) => value || undefined)
    .pipe(z.string().min(1).optional())
    .optional(),
})

const connectedAccountSchema = z.object({
  id: z.string(),
  accountId: z.string(),
  providerId: z.string(),
  displayName: z.string(),
})

const trelloTokenBodySchema = z.object({
  token: z.string().min(1),
  state: z.string().min(1, 'state is required'),
})

const oauthCredentialDraftIdSchema = z
  .string()
  .min(1, 'draftId is required')
  .max(255, 'draftId must be at most 255 characters')

const trelloAuthorizeQuerySchema = z.object({
  returnUrl: z
    .string()
    .min(1, 'Return URL cannot be empty')
    .max(2048, 'Return URL is too long')
    .optional(),
  draftId: oauthCredentialDraftIdSchema.optional(),
})

const trelloCallbackQuerySchema = z
  .object({
    state: z.string().min(1).optional(),
    error: z.string().min(1).optional(),
  })
  .passthrough()

/** Google domain-wide-delegation subject, validated for in-process credential callers. */
export const impersonateEmailSchema = z.string().email()

export const shopifyAuthorizeQuerySchema = z.object({
  shop: z.string().optional(),
  returnUrl: z.string().optional(),
  draftId: oauthCredentialDraftIdSchema.optional(),
})

export const shopifyCallbackQuerySchema = z.object({
  code: z.string().optional(),
  state: z.string().optional(),
  shop: z.string().optional(),
})

const SHOPIFY_SHOP_DOMAIN_REGEX = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]\.myshopify\.com$/
export const shopifyShopDomainSchema = z.string().regex(SHOPIFY_SHOP_DOMAIN_REGEX)

export const listOAuthConnectionsContract = defineRouteContract({
  method: 'GET',
  path: '/api/auth/oauth/connections',
  response: {
    mode: 'json',
    schema: z.object({
      connections: z.array(oauthConnectionSchema),
    }),
  },
})

export const disconnectOAuthContract = defineRouteContract({
  method: 'POST',
  path: '/api/auth/oauth/disconnect',
  body: disconnectOAuthBodySchema,
  response: {
    mode: 'json',
    schema: z.object({
      success: z.literal(true),
    }),
  },
})

export const listConnectedAccountsContract = defineRouteContract({
  method: 'GET',
  path: '/api/auth/accounts',
  query: connectedAccountsQuerySchema,
  response: {
    mode: 'json',
    schema: z.object({
      accounts: z.array(connectedAccountSchema),
    }),
  },
})

export const storeTrelloTokenContract = defineRouteContract({
  method: 'POST',
  path: '/api/auth/trello/store',
  body: trelloTokenBodySchema,
  response: {
    mode: 'json',
    schema: z.object({ success: z.boolean(), error: z.string().optional() }),
  },
})

export const authorizeTrelloContract = defineRouteContract({
  method: 'GET',
  path: '/api/auth/trello/authorize',
  query: trelloAuthorizeQuerySchema,
  response: { mode: 'redirect' },
})

export const trelloCallbackContract = defineRouteContract({
  method: 'GET',
  path: '/api/auth/trello/callback',
  query: trelloCallbackQuerySchema,
  response: { mode: 'text' },
})

const MAX_OAUTH_RETURN_URL_LENGTH = 2048
const MAX_OAUTH_STATE_LENGTH = 256
const MAX_OAUTH_ERROR_LENGTH = 2048

const instagramAuthorizeQuerySchema = z.object({
  returnUrl: z
    .string()
    .min(1, 'Return URL cannot be empty')
    .max(MAX_OAUTH_RETURN_URL_LENGTH, 'Return URL is too long')
    .optional(),
  workspaceId: workspaceIdSchema.optional(),
  draftId: oauthCredentialDraftIdSchema.optional(),
})

export const authorizeInstagramContract = defineRouteContract({
  method: 'GET',
  path: '/api/auth/instagram/authorize',
  query: instagramAuthorizeQuerySchema,
  response: { mode: 'redirect' },
})

const instagramCallbackQuerySchema = z.object({
  code: z
    .string()
    .min(1, 'Authorization code cannot be empty')
    .max(MAX_OAUTH_CODE_LENGTH, 'Authorization code is too long')
    .optional(),
  state: z
    .string()
    .min(1, 'OAuth state cannot be empty')
    .max(MAX_OAUTH_STATE_LENGTH, 'OAuth state is too long')
    .optional(),
  error: z
    .string()
    .min(1, 'OAuth error cannot be empty')
    .max(MAX_OAUTH_ERROR_LENGTH, 'OAuth error is too long')
    .optional(),
  error_reason: z
    .string()
    .min(1, 'OAuth error reason cannot be empty')
    .max(MAX_OAUTH_ERROR_LENGTH, 'OAuth error reason is too long')
    .optional(),
  error_description: z
    .string()
    .min(1, 'OAuth error description cannot be empty')
    .max(MAX_OAUTH_ERROR_LENGTH, 'OAuth error description is too long')
    .optional(),
})

export const instagramCallbackContract = defineRouteContract({
  method: 'GET',
  path: '/api/auth/oauth2/callback/instagram',
  query: instagramCallbackQuerySchema,
  response: { mode: 'redirect' },
})

const quickBooksCallbackQuerySchema = z
  .object({
    code: z
      .string()
      .min(1, 'Authorization code cannot be empty')
      .max(MAX_OAUTH_CODE_LENGTH, 'Authorization code is too long')
      .optional(),
    state: z.string().min(1, 'OAuth state cannot be empty').max(4096, 'OAuth state is too long'),
    realmId: z
      .string()
      .min(1, 'QuickBooks company identity cannot be empty')
      .max(64, 'QuickBooks company identity is too long')
      .optional(),
    error: z.string().min(1).max(MAX_OAUTH_ERROR_LENGTH).optional(),
    error_description: z.string().min(1).max(MAX_OAUTH_ERROR_LENGTH).optional(),
  })
  .strip()

export const quickBooksCallbackContract = defineRouteContract({
  method: 'GET',
  path: '/api/auth/oauth2/callback/quickbooks',
  query: quickBooksCallbackQuerySchema,
  response: { mode: 'redirect' },
})

const bambooHRAuthorizeQuerySchema = z.object({
  /** Raw user input; the route reduces it to a company domain or asks again. */
  companyDomain: z.string().max(2048, 'Company domain is too long').optional(),
  draftId: oauthCredentialDraftIdSchema,
  returnUrl: z
    .string()
    .min(1, 'Return URL cannot be empty')
    .max(MAX_OAUTH_RETURN_URL_LENGTH, 'Return URL is too long')
    .optional(),
})

export const authorizeBambooHRContract = defineRouteContract({
  method: 'GET',
  path: '/api/auth/bamboohr/authorize',
  query: bambooHRAuthorizeQuerySchema,
  response: { mode: 'redirect' },
})

const bambooHRCallbackQuerySchema = z
  .object({
    code: z
      .string()
      .min(1, 'Authorization code cannot be empty')
      .max(MAX_OAUTH_CODE_LENGTH, 'Authorization code is too long')
      .optional(),
    state: z.string().min(1, 'OAuth state cannot be empty').max(4096, 'OAuth state is too long'),
    error: z.string().min(1).max(MAX_OAUTH_ERROR_LENGTH).optional(),
  })
  .strip()

export const bambooHRCallbackContract = defineRouteContract({
  method: 'GET',
  path: '/api/auth/oauth2/callback/bamboohr',
  query: bambooHRCallbackQuerySchema,
  response: { mode: 'redirect' },
})

const authorizeOAuth2QuerySchema = z
  .object({
    draftId: oauthCredentialDraftIdSchema.optional(),
    providerId: z.string().min(1, 'providerId is required').optional(),
    workspaceId: workspaceIdSchema.optional(),
    callbackURL: z.string().min(1).optional(),
    credentialId: z.string().min(1).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.draftId) {
      for (const field of ['providerId', 'workspaceId', 'credentialId'] as const) {
        if (data[field] !== undefined) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [field],
            message: `${field} cannot be combined with draftId`,
          })
        }
      }
      return
    }
    if (!data.providerId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['providerId'],
        message: 'providerId is required',
      })
    }
    if (!data.workspaceId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['workspaceId'],
        message: 'workspaceId is required',
      })
    }
  })

export const authorizeOAuth2Contract = defineRouteContract({
  method: 'GET',
  path: '/api/auth/oauth2/authorize',
  query: authorizeOAuth2QuerySchema,
  response: { mode: 'redirect' },
})
