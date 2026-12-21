import { z } from 'zod'
import {
  addAccessGrantMembers,
  createAccessGrant,
  deleteAccessGrant,
  getAccessGrant,
  listAccessGrants,
  listAccessItemHolders,
  readMemberEffectiveAccess,
  removeAccessGrantMember,
  updateAccessGrant,
  updateAccessGrantMember,
} from '@/lib/access-grants/application/use-cases'
import {
  accessItemHoldersQuerySchema,
  addAccessGrantMembersBodySchema,
  createAccessGrantBodySchema,
  effectiveAccessQuerySchema,
  listAccessGrantsQuerySchema,
  updateAccessGrantBodySchema,
  updateAccessGrantMemberBodySchema,
} from '@/lib/api/contracts/access-grants'
import {
  presentAccessGrant,
  presentAccessGrantDetail,
  presentAccessItemHolders,
  presentEffectiveAccess,
  readAccessGrantChanges,
  readAccessGrantEndsAt,
  readAccessGrantPeople,
} from '@/lib/api/server/access-grant-presenters'
import {
  settingsOperation,
  settingsOrganizationId,
} from '@/lib/mothership/tools/server/settings-operation'

const grantTarget = { grantId: z.string().min(1).max(200) }
const grantMemberTarget = { ...grantTarget, userId: z.string().min(1).max(200) }

/** Admin role, item validation, the lock, audit and webhooks stay in the use cases. */
export const accessGrantSettingsActions = {
  list_grants: settingsOperation('read', listAccessGrantsQuerySchema, async (context, input) => {
    const grants = await listAccessGrants.execute({
      principal: context.principal,
      input: { ...input, organizationId: settingsOrganizationId(context) },
    })
    return { grants: grants.map(presentAccessGrant) }
  }),
  get_grant: settingsOperation('read', z.strictObject(grantTarget), async (context, input) => ({
    grant: presentAccessGrantDetail(
      await getAccessGrant.execute({
        principal: context.principal,
        input: { ...input, organizationId: settingsOrganizationId(context) },
      })
    ),
  })),
  create_grant: settingsOperation('write', createAccessGrantBodySchema, async (context, body) => ({
    grant: presentAccessGrantDetail(
      await createAccessGrant.execute({
        principal: context.principal,
        input: {
          organizationId: settingsOrganizationId(context),
          ...readAccessGrantChanges(body),
          members: body.members ? readAccessGrantPeople(body.members) : undefined,
        },
      })
    ),
  })),
  update_grant: settingsOperation(
    'write',
    z.strictObject({ ...grantTarget, changes: updateAccessGrantBodySchema }),
    async (context, input) => {
      const { grant } = await updateAccessGrant.execute({
        principal: context.principal,
        input: {
          organizationId: settingsOrganizationId(context),
          grantId: input.grantId,
          changes: readAccessGrantChanges(input.changes),
        },
      })
      return { grant: presentAccessGrantDetail(grant) }
    }
  ),
  delete_grant: settingsOperation('write', z.strictObject(grantTarget), async (context, input) => {
    await deleteAccessGrant.execute({
      principal: context.principal,
      input: { ...input, organizationId: settingsOrganizationId(context) },
    })
    return { success: true }
  }),
  add_grant_members: settingsOperation(
    'write',
    addAccessGrantMembersBodySchema.extend(grantTarget).strict(),
    async (context, input) => {
      const { grant, added } = await addAccessGrantMembers.execute({
        principal: context.principal,
        input: {
          organizationId: settingsOrganizationId(context),
          grantId: input.grantId,
          members: readAccessGrantPeople(input.members),
        },
      })
      return { grant: presentAccessGrantDetail(grant), addedUserIds: added }
    }
  ),
  update_grant_member: settingsOperation(
    'write',
    updateAccessGrantMemberBodySchema.extend(grantMemberTarget).strict(),
    async (context, input) => ({
      grant: presentAccessGrantDetail(
        await updateAccessGrantMember.execute({
          principal: context.principal,
          input: {
            organizationId: settingsOrganizationId(context),
            grantId: input.grantId,
            userId: input.userId,
            endsAt: readAccessGrantEndsAt(input.endsAt),
          },
        })
      ),
    })
  ),
  remove_grant_member: settingsOperation(
    'write',
    z.strictObject(grantMemberTarget),
    async (context, input) => ({
      grant: presentAccessGrantDetail(
        await removeAccessGrantMember.execute({
          principal: context.principal,
          input: { ...input, organizationId: settingsOrganizationId(context) },
        })
      ),
    })
  ),
  read_effective_access: settingsOperation(
    'read',
    effectiveAccessQuerySchema,
    async (context, input) =>
      presentEffectiveAccess(
        await readMemberEffectiveAccess.execute({
          principal: context.principal,
          input: { ...input, organizationId: settingsOrganizationId(context) },
        })
      )
  ),
  list_item_holders: settingsOperation(
    'read',
    accessItemHoldersQuerySchema,
    async (context, input) =>
      presentAccessItemHolders(
        await listAccessItemHolders.execute({
          principal: context.principal,
          input: { ...input, organizationId: settingsOrganizationId(context) },
        })
      )
  ),
}
