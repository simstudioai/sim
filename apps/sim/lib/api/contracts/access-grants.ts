import { z } from 'zod'
import {
  ACCESS_GRANT_NAME_MAX_LENGTH,
  MAX_ACCESS_GRANT_ITEMS,
  MAX_ACCESS_GRANT_MEMBERS_PER_CALL,
  MAX_ACCESS_GRANT_WORKSPACES,
  MAX_LISTED_ACCESS_GRANT_MEMBERS,
} from '@/lib/access-grants/constants'
import {
  MAX_ID_LENGTH,
  noInputSchema,
  nonEmptyIdSchema,
  organizationIdSchema,
} from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'
import { PERMISSION_GROUP_FIELDS } from '@/lib/permission-groups/fields'

const ACCESS_GRANT_ITEM_OUTCOMES = [
  'lifted',
  'already_allowed',
  'unavailable',
  'parent_unavailable',
  'unknown_item',
  'deployment_restricted',
] as const

const idSchema = nonEmptyIdSchema.max(MAX_ID_LENGTH)
const timestampSchema = z.iso.datetime()

const accessGrantItemKeySchema = z
  .string()
  .min(1)
  .max(1024)
  .describe(
    'An item key from the access-request catalog, such as `feature:hideApiKeysTab`, `integration:slack_v2`, `provider:anthropic`, `model:gpt-5`, `tool:slack_message`, `knowledge_connector:notion`, `file_share_auth:password`, or `chat_deploy_auth:sso`; or `api:search` for Search API, or `oauth_app:` and an OAuth app name or HTTPS origin.'
  )

const endsAtInputSchema = z.iso.datetime({ offset: true })

const accessGrantPersonInputSchema = z
  .object({
    userId: idSchema.describe('A member of the organization.'),
    endsAt: endsAtInputSchema
      .nullable()
      .optional()
      .describe('When this person’s access through the grant ends. Omit or null for no end.'),
  })
  .strict()

const accessGrantAudienceSchema = z.enum(['people', 'workspaces'])

const accessGrantNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(ACCESS_GRANT_NAME_MAX_LENGTH)
  .describe('Grant name, unique in the organization.')
const accessGrantReasonSchema = z
  .string()
  .trim()
  .min(1)
  .max(1000)
  .describe('Why the grant gives these items, shown wherever the grant decides a setting.')
const accessGrantWorkspaceIdsSchema = z
  .array(idSchema)
  .min(
    1,
    'workspaceIds cannot be empty; to apply the grant everywhere, set appliesEverywhere to true'
  )
  .max(MAX_ACCESS_GRANT_WORKSPACES)
  .describe(
    'Workspaces the grant applies in, at least one; not allowed with `appliesEverywhere: true`.'
  )
const appliesEverywhereInputSchema = z
  .boolean()
  .describe(
    'Whether the grant applies everywhere: in every workspace of the organization and outside any workspace. Items that only take effect outside a workspace, such as Search API, need it. Otherwise send `workspaceIds`, which a new grant needs.'
  )
const accessGrantItemsSchema = z
  .array(accessGrantItemKeySchema)
  .min(1, 'items cannot be empty')
  .max(MAX_ACCESS_GRANT_ITEMS)
  .describe(
    'Items to give. Each lifts a setting the governing permission group marks as requestable; settings the group withholds from requests stay withheld. Items meant for automated runs, which are the trigger blocks such as `integration:schedule` and the public API (`feature:disablePublicApi`), need a grant for workspaces. Prerequisites are added as items of their own.'
  )
const directoryGroupIdSchema = idSchema.describe(
  'A directory (SCIM) group of the organization whose members the grant also applies to, as the directory syncs them.'
)

export const createAccessGrantBodySchema = z
  .object({
    name: accessGrantNameSchema,
    reason: accessGrantReasonSchema,
    audience: accessGrantAudienceSchema
      .optional()
      .describe(
        'Whom the grant is for, fixed once created. `people`, the default: the `members` and directory group it names. `workspaces`: everyone working in its `workspaceIds` and every run there, automated ones included; it needs `workspaceIds` and takes no `appliesEverywhere: true`, `members` or `directoryGroupId`.'
      ),
    items: accessGrantItemsSchema,
    appliesEverywhere: appliesEverywhereInputSchema.optional(),
    workspaceIds: accessGrantWorkspaceIdsSchema.optional(),
    endsAt: endsAtInputSchema
      .nullable()
      .optional()
      .describe('When the whole grant ends. Omit or null for no end.'),
    members: z
      .array(accessGrantPersonInputSchema)
      .max(MAX_ACCESS_GRANT_MEMBERS_PER_CALL)
      .optional()
      .describe('Organization members to name on the grant.'),
    directoryGroupId: directoryGroupIdSchema.optional(),
  })
  .strict()

export const updateAccessGrantBodySchema = z
  .object({
    name: accessGrantNameSchema.optional(),
    reason: accessGrantReasonSchema.optional(),
    items: accessGrantItemsSchema.optional(),
    appliesEverywhere: appliesEverywhereInputSchema.optional(),
    workspaceIds: accessGrantWorkspaceIdsSchema.optional(),
    endsAt: endsAtInputSchema
      .nullable()
      .optional()
      .describe('When the whole grant ends; null removes the end date.'),
    directoryGroupId: directoryGroupIdSchema
      .nullable()
      .optional()
      .describe('The directory group the grant also applies to; null removes it.'),
  })
  .strict()
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    message: 'At least one grant field is required',
  })

export const addAccessGrantMembersBodySchema = z
  .object({
    members: z
      .array(accessGrantPersonInputSchema)
      .min(1, 'members cannot be empty')
      .max(MAX_ACCESS_GRANT_MEMBERS_PER_CALL)
      .describe(
        'Organization members to name. Someone already on the grant is left as they are; change their end date on the member instead.'
      ),
  })
  .strict()

export const updateAccessGrantMemberBodySchema = z
  .object({
    endsAt: endsAtInputSchema
      .nullable()
      .describe('When this person’s access through the grant ends; null for no end.'),
  })
  .strict()

const grantIdSchema = z.string().describe('Access grant identifier.')
const grantNameSchema = z.string().describe('Access grant name.')
const grantReasonSchema = z.string().describe('Why the grant gives what it gives.')
const grantAudienceSchema = accessGrantAudienceSchema.describe(
  '`people` when the grant is for the people and directory group it names, whose own actions alone use it; `workspaces` when it is for everyone working in its workspaces and every run there, automated ones included.'
)
const grantEndsAtSchema = timestampSchema
  .nullable()
  .describe('When the access ends; null when it does not.')
const groupResolutionSchema = z
  .enum(['workspace', 'default'])
  .describe('How the group governs: it lists the workspace, or it is the organization default.')
const personNameSchema = z.string().nullable().describe('The person’s name.')
const personEmailSchema = z.string().describe('The person’s email address.')
const userIdSchema = z.string().describe('User identifier.')

const accessGrantItemSchema = z.object({
  key: z.string().describe('The item key.'),
  includedForKey: z
    .string()
    .nullable()
    .describe(
      'The item this one was added for as a prerequisite; null when it was given directly.'
    ),
  parentKeys: z.array(z.string()).describe('The prerequisites of this item.'),
})

const accessGrantDirectoryGroupSchema = z
  .object({
    scimGroupId: z.string().describe('Directory group identifier.'),
    displayName: z.string().describe('Directory group name, as the directory sent it.'),
    memberCount: z
      .number()
      .int()
      .nonnegative()
      .describe('How many people the directory group holds.'),
  })
  .nullable()
  .describe('The directory group the grant also applies to; null when none.')

export const accessGrantSchema = z.object({
  id: grantIdSchema,
  organizationId: z.string().describe('Organization that owns the grant.'),
  name: grantNameSchema,
  reason: grantReasonSchema,
  audience: grantAudienceSchema,
  endsAt: timestampSchema.nullable().describe('When the whole grant ends; null when it does not.'),
  personalUserId: z
    .string()
    .nullable()
    .describe(
      'For a personal grant, which approving one person’s requests made and which names only them: that person. Null for other grants.'
    ),
  createdBy: z
    .string()
    .nullable()
    .describe('Who created it; null for an organization API key or a deleted user.'),
  createdAt: timestampSchema.describe('When the grant was created.'),
  updatedAt: timestampSchema.describe('When the grant last changed.'),
  items: z.array(accessGrantItemSchema).describe('What the grant gives, prerequisites included.'),
  appliesEverywhere: z
    .boolean()
    .describe(
      'Whether the grant applies everywhere in the organization: every workspace, and outside any workspace.'
    ),
  workspaceIds: z
    .array(z.string())
    .describe(
      'Workspaces a grant that does not apply everywhere applies in. Empty for one that applies everywhere, or whose workspaces are all gone, which then applies nowhere: read `appliesEverywhere` to tell them apart. A write never takes an empty list.'
    ),
  memberCount: z.number().int().nonnegative().describe('People named on the grant by hand.'),
  directoryGroup: accessGrantDirectoryGroupSchema,
})

const accessGrantMemberSchema = z.object({
  userId: userIdSchema,
  name: personNameSchema,
  email: personEmailSchema,
  endsAt: timestampSchema
    .nullable()
    .describe('When this person’s access through the grant ends; null when it does not.'),
  addedBy: z.string().nullable().describe('Who named them; null for an API key or Sim.'),
  createdAt: timestampSchema.describe('When they were named.'),
})

export const accessGrantDetailSchema = accessGrantSchema.extend({
  members: z
    .array(accessGrantMemberSchema)
    .describe('People named by hand, by email; at most 500 are listed, `memberCount` counts all.'),
  requestedBy: z
    .array(
      z.object({
        userId: userIdSchema,
        name: personNameSchema,
        email: personEmailSchema,
        left: z
          .boolean()
          .describe('Whether they are no longer in the organization or the grant’s workspaces.'),
      })
    )
    .describe(
      'For a workspace grant that approving requests made: the people who asked, by name, at most 500. Empty for other grants. The grant stays when they leave.'
    ),
})

const grantSourceSchema = z.object({
  grantId: grantIdSchema,
  grantName: grantNameSchema,
  reason: grantReasonSchema,
  endsAt: grantEndsAtSchema,
  itemKeys: z.array(z.string()).describe('The grant’s items that changed this setting.'),
})

const settingValueSchema = z
  .union([z.boolean(), z.array(z.string()), z.string(), z.null()])
  .describe('The setting’s value for the member, as a permission group config holds it.')

export const effectiveAccessSchema = z.object({
  userId: userIdSchema,
  member: z
    .object({ name: personNameSchema, email: personEmailSchema })
    .describe('The member the access is read for.'),
  workspaceId: z
    .string()
    .nullable()
    .describe('The workspace read for; null for access outside any workspace.'),
  group: z
    .object({
      permissionGroupId: z.string().describe('Permission group identifier.'),
      groupName: z.string().describe('Permission group name.'),
      resolution: groupResolutionSchema,
    })
    .nullable()
    .describe(
      'The permission group that governs the member there; null when none does, as for organization owners and admins.'
    ),
  settings: z
    .array(
      z.object({
        key: z
          .enum(Object.keys(PERMISSION_GROUP_FIELDS) as [string, ...string[]])
          .describe('The permission group setting.'),
        value: settingValueSchema,
        source: z
          .enum(['group', 'grant', 'none'])
          .describe(
            '`grant` when a grant changed it, `group` when the group decided it, `none` when no group governs.'
          ),
        grants: z.array(grantSourceSchema).describe('The grants that changed it.'),
      })
    )
    .describe('Every setting, with its value and what decided it.'),
  grants: z
    .array(
      z.object({
        grantId: grantIdSchema,
        grantName: grantNameSchema,
        reason: grantReasonSchema,
        endsAt: grantEndsAtSchema,
        personal: z
          .boolean()
          .describe(
            'Whether this is the member’s personal grant, made by approving their requests.'
          ),
        audience: grantAudienceSchema,
        items: z
          .array(
            z.object({
              key: z.string().describe('The item key.'),
              outcome: z
                .enum(ACCESS_GRANT_ITEM_OUTCOMES)
                .describe(
                  '`lifted` when the grant gave it; `already_allowed` when the group allows it anyway; `unavailable` or `parent_unavailable` when the group withholds it, or a prerequisite, from requests; `deployment_restricted` when the deployment does not allow it at all.'
                ),
            })
          )
          .describe('What each of the grant’s items did.'),
      })
    )
    .describe(
      'The grants that apply to the member there, their own and the workspace’s, with what each item did.'
    ),
})

export const accessItemHoldersSchema = z.object({
  item: z.string().describe('The item key.'),
  groups: z
    .array(
      z.object({
        permissionGroupId: z.string().describe('Permission group identifier.'),
        groupName: z.string().describe('Permission group name.'),
        resolution: groupResolutionSchema,
        state: z
          .enum(['allowed', 'requestable', 'unavailable'])
          .describe(
            'Whether the group allows the item, withholds it, or withholds it from requests.'
          ),
      })
    )
    .describe('The permission groups that decide the item there.'),
  grants: z
    .array(
      z.object({
        grantId: grantIdSchema,
        grantName: grantNameSchema,
        reason: grantReasonSchema,
        endsAt: grantEndsAtSchema,
        audience: grantAudienceSchema,
        appliesEverywhere: z.boolean().describe('Whether the grant applies everywhere.'),
        workspaceIds: z
          .array(z.string())
          .describe('Workspaces a grant that does not apply everywhere applies in.'),
        includedForKey: z
          .string()
          .nullable()
          .describe(
            'The item the grant holds this one for, as a prerequisite; null when given directly.'
          ),
        members: z
          .array(
            z.object({
              userId: userIdSchema,
              name: personNameSchema,
              email: personEmailSchema,
              endsAt: grantEndsAtSchema,
            })
          )
          .describe(
            'People named by hand whose access has not ended, at most 500 per grant; `memberCount` counts everyone named.'
          ),
        memberCount: z.number().int().nonnegative().describe('People named on the grant by hand.'),
        directoryGroup: accessGrantDirectoryGroupSchema,
      })
    )
    .describe('Live grants that hold the item and apply there.'),
  personalGrantsTruncated: z
    .boolean()
    .describe(
      'True when more than 500 personal grants give the item there, so `grants` lists only the oldest 500; list one member’s personal grants with `personalUserId` on the grants list.'
    ),
})

const organizationParamsSchema = z.object({ id: organizationIdSchema })
const grantParamsSchema = organizationParamsSchema.extend({ grantId: idSchema })
const grantMemberParamsSchema = grantParamsSchema.extend({ userId: idSchema })

const grantResponseSchema = z.object({
  grant: accessGrantDetailSchema.describe('The grant, with the people it names by hand.'),
})

export const addedAccessGrantMembersSchema = z
  .array(z.string())
  .describe(
    'The people this call named. Anyone else sent was already on the grant and kept their end date.'
  )

export const listAccessGrantsQuerySchema = z
  .object({
    personalUserId: idSchema
      .optional()
      .describe(
        'List this member’s personal grants, which approving their requests made, instead of the shared grants.'
      ),
  })
  .strict()

export const effectiveAccessQuerySchema = z
  .object({
    userId: idSchema.describe('The organization member to read access for.'),
    workspaceId: idSchema
      .optional()
      .describe('Read access in this workspace; omit for outside one.'),
  })
  .strict()

export const accessItemHoldersQuerySchema = z
  .object({
    item: accessGrantItemKeySchema,
    workspaceId: idSchema
      .optional()
      .describe('Read who has it in this workspace; omit for outside one.'),
    memberLimit: z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_LISTED_ACCESS_GRANT_MEMBERS)
      .optional()
      .describe(
        `Most people to list per grant, up to ${MAX_LISTED_ACCESS_GRANT_MEMBERS}, which is the default. \`memberCount\` always counts everyone.`
      ),
  })
  .strict()

const listAccessGrantMembersQuerySchema = z
  .object({
    search: z
      .string()
      .trim()
      .max(200, 'search cannot exceed 200 characters')
      .optional()
      .describe('Narrow to people whose name or email contains this.'),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .describe('People per page; 100 when omitted.'),
    cursor: z.string().min(1).optional().describe('The `nextCursor` of the previous page.'),
  })
  .strict()

export const listAccessGrantsContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/access-grants',
  params: organizationParamsSchema,
  query: listAccessGrantsQuerySchema,
  response: { mode: 'json', schema: z.object({ grants: z.array(accessGrantSchema) }) },
})

export const createAccessGrantContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/access-grants',
  params: organizationParamsSchema,
  body: createAccessGrantBodySchema,
  response: { mode: 'json', schema: grantResponseSchema },
})

export const getAccessGrantContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/access-grants/[grantId]',
  params: grantParamsSchema,
  query: noInputSchema,
  response: { mode: 'json', schema: grantResponseSchema },
})

export const updateAccessGrantContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/organizations/[id]/access-grants/[grantId]',
  params: grantParamsSchema,
  body: updateAccessGrantBodySchema,
  response: { mode: 'json', schema: grantResponseSchema },
})

export const deleteAccessGrantContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/organizations/[id]/access-grants/[grantId]',
  params: grantParamsSchema,
  response: { mode: 'json', schema: z.object({ success: z.literal(true) }) },
})

export const addAccessGrantMembersContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/access-grants/[grantId]/members',
  params: grantParamsSchema,
  body: addAccessGrantMembersBodySchema,
  response: {
    mode: 'json',
    schema: grantResponseSchema.extend({ addedUserIds: addedAccessGrantMembersSchema }),
  },
})

/** The people a grant names by hand, by email, a page at a time. */
export const listAccessGrantMembersContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/access-grants/[grantId]/members',
  params: grantParamsSchema,
  query: listAccessGrantMembersQuerySchema,
  response: {
    mode: 'json',
    schema: z.object({
      members: z.array(accessGrantMemberSchema),
      nextCursor: z.string().nullable().describe('Resumes the list; null on the last page.'),
    }),
  },
})

export const updateAccessGrantMemberContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/organizations/[id]/access-grants/[grantId]/members/[userId]',
  params: grantMemberParamsSchema,
  body: updateAccessGrantMemberBodySchema,
  response: { mode: 'json', schema: grantResponseSchema },
})

export const removeAccessGrantMemberContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/organizations/[id]/access-grants/[grantId]/members/[userId]',
  params: grantMemberParamsSchema,
  response: { mode: 'json', schema: grantResponseSchema },
})

export const readEffectiveAccessContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/effective-access',
  params: organizationParamsSchema,
  query: effectiveAccessQuerySchema,
  response: { mode: 'json', schema: z.object({ access: effectiveAccessSchema }) },
})

export const listAccessItemHoldersContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/access-grants/holders',
  params: organizationParamsSchema,
  query: accessItemHoldersQuerySchema,
  response: { mode: 'json', schema: z.object({ holders: accessItemHoldersSchema }) },
})
