import { z } from 'zod'
import {
  batchWorkspaceInvitationBodySchema,
  invitationMembershipSchema,
} from '@/lib/api/contracts/invitations'
import {
  organizationUsageBreakdownQuerySchema,
  organizationUsageEventsQuerySchema,
  organizationUsageSummaryQuerySchema,
} from '@/lib/api/contracts/organization-usage'
import {
  createPermissionGroupBodySchema,
  updatePermissionGroupBodySchema,
} from '@/lib/api/contracts/permission-groups'
import { organizationRoleSchema } from '@/lib/api/contracts/primitives'
import { RETIRED_WORKSPACE_REPORT_KINDS } from '@/lib/api/contracts/v2/retired-workspaces'
import { updateWorkspacePermissionsBodySchema } from '@/lib/api/contracts/workspaces'
import { listWorkspaceInvitations } from '@/lib/invitations/application/list-workspace-invitations'
import {
  cancelInvitation,
  cancelWorkspaceInvitation,
  resendInvitation,
  resendWorkspaceInvitation,
} from '@/lib/invitations/application/manage-invitation'
import {
  sendOrganizationInvitationBatch,
  sendWorkspaceInvitationBatch,
} from '@/lib/invitations/application/send-invitation-batch'
import { accessGrantSettingsActions } from '@/lib/mothership/tools/server/settings-access-grants'
import { accessRequestSettingsActions } from '@/lib/mothership/tools/server/settings-access-requests'
import {
  memberUsageLimitSettingsActions,
  usageLimitSettingsActions,
} from '@/lib/mothership/tools/server/settings-billing'
import { archivedChatSettingsActions } from '@/lib/mothership/tools/server/settings-chats'
import {
  projectSettingsUsageBreakdown,
  projectSettingsWorkspace,
  readSettingsGroups,
  readSettingsRoster,
  readSettingsRosterAccess,
  settingsPage,
  settingsPageOf,
  settingsPageSchema,
} from '@/lib/mothership/tools/server/settings-collections'
import { connectedAccountSettingsActions } from '@/lib/mothership/tools/server/settings-connected-accounts'
import { customBlockSettingsActions } from '@/lib/mothership/tools/server/settings-custom-blocks'
import {
  organizationByokSettingsActions,
  personalKeySettingsActions,
  workspaceByokSettingsActions,
  workspaceKeySettingsActions,
} from '@/lib/mothership/tools/server/settings-keys'
import {
  deferredSettingsOperation,
  type SettingsOperation,
  settingsOperation,
  settingsOrganizationId,
  settingsWorkspaceId,
} from '@/lib/mothership/tools/server/settings-operation'
import { organizationDomainSettingsActions } from '@/lib/mothership/tools/server/settings-security'
import { simLinkSettingsActions } from '@/lib/mothership/tools/server/settings-sim-links'
import {
  previewOrganizationMemberRemoval,
  removeOrganizationMember,
  updateOrganizationMember,
} from '@/lib/organizations/application/members'
import {
  createPermissionGroup,
  deletePermissionGroup,
  getPermissionGroup,
  listPermissionGroupWorkspaces,
  updatePermissionGroup,
} from '@/lib/permission-groups/application/use-cases'
import { updateWorkspacePermissions } from '@/lib/workspaces/application/manage-permissions'
import { removeWorkspaceMember } from '@/lib/workspaces/application/remove-member'
import {
  listRetiredWorkspaceReportItems,
  readRetiredWorkspaceReport,
} from '@/lib/workspaces/member-workspaces/report'

function dates<T extends { startDate?: string; endDate?: string }>(input: T) {
  return {
    ...input,
    startDate: input.startDate ? new Date(input.startDate) : undefined,
    endDate: input.endDate ? new Date(input.endDate) : undefined,
  }
}

/** Collection actions are selected from code, never arbitrary routes, operation IDs or permission tags. */
export const settingsOperations: Record<string, Record<string, SettingsOperation>> = {
  'workspace/custom-blocks': customBlockSettingsActions,
  'organization/sso': organizationDomainSettingsActions,
  'account/billing': usageLimitSettingsActions,
  'organization/billing': {
    ...usageLimitSettingsActions,
    ...memberUsageLimitSettingsActions,
  },
  'workspace/recently-deleted': archivedChatSettingsActions,
  'organization/recently-deleted': archivedChatSettingsActions,
  'account/api-keys': personalKeySettingsActions,
  'workspace/api-keys': workspaceKeySettingsActions,
  'workspace/byok': workspaceByokSettingsActions,
  'organization/byok': organizationByokSettingsActions,
  'organization/search-slack': {
    configure: deferredSettingsOperation('write', async () => {
      const [{ configureSlackSearchInstallation }, { slackSearchSettingsPatchSchema }] =
        await Promise.all([
          import('@/ee/slack-search/application/installations'),
          import('@/ee/slack-search/application/settings-projection'),
        ])
      return {
        schema: slackSearchSettingsPatchSchema,
        execute: (context, input) =>
          configureSlackSearchInstallation.execute({
            principal: context.principal,
            input: { ...input, organizationId: settingsOrganizationId(context) },
          }),
      }
    }),
    remove: settingsOperation(
      'write',
      z.strictObject({ installationId: z.string().min(1).max(200) }),
      async (context, input) => {
        const { removeSlackSearchInstallation } =
          await import('@/ee/slack-search/application/installations')
        return removeSlackSearchInstallation.execute({
          principal: context.principal,
          input: { ...input, organizationId: settingsOrganizationId(context) },
        })
      }
    ),
  },
  'workspace/teammates': {
    list_invitations: settingsOperation('read', z.strictObject({}), (context) =>
      listWorkspaceInvitations.execute({
        principal: context.principal,
        input: { workspaceId: settingsWorkspaceId(context) },
      })
    ),
    invite: settingsOperation(
      'write',
      z.strictObject({
        emails: batchWorkspaceInvitationBodySchema.shape.emails,
        permission: batchWorkspaceInvitationBodySchema.shape.permission,
        membership: batchWorkspaceInvitationBodySchema.shape.membership,
      }),
      (context, input) =>
        sendWorkspaceInvitationBatch.execute({
          principal: context.principal,
          input: { ...input, workspaceIds: [settingsWorkspaceId(context)] },
        })
    ),
    resend_invitation: settingsOperation(
      'write',
      z.strictObject({ invitationId: z.string().min(1).max(200) }),
      (context, input) =>
        resendWorkspaceInvitation.execute({
          principal: context.principal,
          input: { ...input, workspaceId: settingsWorkspaceId(context) },
        })
    ),
    cancel_invitation: settingsOperation(
      'write',
      z.strictObject({ invitationId: z.string().min(1).max(200) }),
      (context, input) =>
        cancelWorkspaceInvitation.execute({
          principal: context.principal,
          input: { ...input, workspaceId: settingsWorkspaceId(context) },
        })
    ),
    remove: settingsOperation(
      'write',
      z.strictObject({ userId: z.string().min(1).max(200) }),
      (context, input) =>
        removeWorkspaceMember.execute({
          principal: context.principal,
          input: { ...input, workspaceId: settingsWorkspaceId(context) },
        })
    ),
    set_permissions: settingsOperation(
      'write',
      updateWorkspacePermissionsBodySchema.strict(),
      (context, input) =>
        updateWorkspacePermissions.execute({
          principal: context.principal,
          input: { ...input, workspaceId: settingsWorkspaceId(context) },
        })
    ),
  },
  'organization/connected-accounts': connectedAccountSettingsActions,
  'organization/data-drains': {
    get: settingsOperation(
      'read',
      z.strictObject({ drainId: z.string().min(1) }),
      async (context, input) => {
        const [{ getDataDrain }, { projectDataDrainForTool }] = await Promise.all([
          import('@/ee/data-drains/application/drains'),
          import('@/ee/data-drains/application/tool-projection'),
        ])
        return projectDataDrainForTool(
          await getDataDrain.execute({
            principal: context.principal,
            input: { ...input, organizationId: settingsOrganizationId(context) },
          })
        )
      }
    ),
    update: deferredSettingsOperation('write', async () => {
      const [{ updateDataDrain }, { dataDrainToolPatchSchema, projectDataDrainForTool }] =
        await Promise.all([
          import('@/ee/data-drains/application/drains'),
          import('@/ee/data-drains/application/tool-projection'),
        ])
      return {
        schema: z.strictObject({ drainId: z.string().min(1), changes: dataDrainToolPatchSchema }),
        execute: async (context, { drainId, changes }) =>
          projectDataDrainForTool(
            await updateDataDrain.execute({
              principal: context.principal,
              input: { drainId, organizationId: settingsOrganizationId(context), body: changes },
            })
          ),
      }
    }),
    delete: settingsOperation(
      'write',
      z.strictObject({ drainId: z.string().min(1) }),
      async (context, input) => {
        const { deleteDataDrain } = await import('@/ee/data-drains/application/drains')
        return {
          deleted: (
            await deleteDataDrain.execute({
              principal: context.principal,
              input: { ...input, organizationId: settingsOrganizationId(context) },
            })
          ).deleted,
        }
      }
    ),
    runs: settingsOperation(
      'read',
      z.strictObject({
        drainId: z.string().min(1),
        limit: z.number().int().min(1).max(200).default(25),
      }),
      async (context, input) => {
        const [{ listDataDrainRuns }, { projectDataDrainRunForTool }] = await Promise.all([
          import('@/ee/data-drains/application/drains'),
          import('@/ee/data-drains/application/tool-projection'),
        ])
        return (
          await listDataDrainRuns.execute({
            principal: context.principal,
            input: { ...input, organizationId: settingsOrganizationId(context) },
          })
        ).map(projectDataDrainRunForTool)
      }
    ),
    run: settingsOperation(
      'write',
      z.strictObject({ drainId: z.string().min(1) }),
      async (context, input) => {
        const { runDataDrain } = await import('@/ee/data-drains/application/drains')
        return {
          status: 'queued',
          jobId: (
            await runDataDrain.execute({
              principal: context.principal,
              input: { ...input, organizationId: settingsOrganizationId(context) },
            })
          ).jobId,
        }
      }
    ),
    test: settingsOperation(
      'read',
      z.strictObject({ drainId: z.string().min(1) }),
      async (context, input) => {
        const { testDataDrain } = await import('@/ee/data-drains/application/drains')
        const result = await testDataDrain.execute({
          principal: context.principal,
          input: { ...input, organizationId: settingsOrganizationId(context) },
        })
        return result.ok
          ? { ok: true }
          : {
              ok: false,
              error: 'Connection test failed. Review the secure Settings form for details.',
            }
      }
    ),
  },
  'organization/grants': accessGrantSettingsActions,
  'organization/access-control': {
    list_groups: settingsOperation('read', settingsPageSchema, readSettingsGroups),
    list_group_workspaces: settingsOperation(
      'read',
      settingsPageSchema.extend({ groupId: z.string().min(1).max(200) }),
      async (context, input) => {
        const result = await getPermissionGroup.execute({
          principal: context.principal,
          input: { groupId: input.groupId, organizationId: settingsOrganizationId(context) },
        })
        return settingsPage(result.workspaces.map(projectSettingsWorkspace), input, (row) => row.id)
      }
    ),
    get_group: settingsOperation(
      'read',
      z.strictObject({ groupId: z.string().min(1) }),
      async (context, input) => {
        const result = await getPermissionGroup.execute({
          principal: context.principal,
          input: { ...input, organizationId: settingsOrganizationId(context) },
        })
        const { workspaces, ...group } = result
        return {
          permissionGroup: {
            ...group,
            name: group.name.slice(0, 300),
            description: group.description?.slice(0, 300) ?? null,
            workspaceCount: workspaces.length,
          },
          workspaceAccess: 'Use list_group_workspaces for paginated workspace scope.',
        }
      }
    ),
    create_group: settingsOperation(
      'write',
      createPermissionGroupBodySchema.strict(),
      (context, settings) =>
        createPermissionGroup.execute({
          principal: context.principal,
          input: { changes: settings, organizationId: settingsOrganizationId(context) },
        })
    ),
    update_group: settingsOperation(
      'write',
      z.strictObject({
        groupId: z.string().min(1),
        settings: updatePermissionGroupBodySchema.strict(),
      }),
      async (context, input) => {
        const { group } = await updatePermissionGroup.execute({
          principal: context.principal,
          input: {
            groupId: input.groupId,
            changes: input.settings,
            organizationId: settingsOrganizationId(context),
          },
        })
        return group
      }
    ),
    delete_group: settingsOperation(
      'write',
      z.strictObject({ groupId: z.string().min(1) }),
      async (context, input) => {
        await deletePermissionGroup.execute({
          principal: context.principal,
          input: { ...input, organizationId: settingsOrganizationId(context) },
        })
        return { success: true }
      }
    ),
    list_workspaces: settingsOperation('read', settingsPageSchema, async (context, input) => {
      const { data, total = 0 } = await listPermissionGroupWorkspaces.execute({
        principal: context.principal,
        input: { organizationId: settingsOrganizationId(context), sortBy: 'id', ...input },
      })
      return settingsPageOf(data.map(projectSettingsWorkspace), total, input)
    }),
  },
  'organization/members': {
    list_page: settingsOperation('read', settingsPageSchema, readSettingsRoster),
    list_member_workspaces: settingsOperation(
      'read',
      settingsPageSchema.extend({ userId: z.string().min(1).max(200) }),
      readSettingsRosterAccess
    ),
    list_invitation_workspaces: settingsOperation(
      'read',
      settingsPageSchema.extend({ invitationId: z.string().min(1).max(200) }),
      readSettingsRosterAccess
    ),
    resend_invitation: settingsOperation(
      'write',
      z.strictObject({ invitationId: z.string().min(1) }),
      (context, input) =>
        resendInvitation.execute({
          principal: context.principal,
          input: { ...input, organizationId: settingsOrganizationId(context) },
        })
    ),
    cancel_invitation: settingsOperation(
      'write',
      z.strictObject({ invitationId: z.string().min(1) }),
      (context, input) =>
        cancelInvitation.execute({
          principal: context.principal,
          input: { ...input, organizationId: settingsOrganizationId(context) },
        })
    ),
    removal_impact: settingsOperation(
      'read',
      z.strictObject({ userId: z.string().min(1).max(200) }),
      (context, input) =>
        previewOrganizationMemberRemoval.execute({
          principal: context.principal,
          input: { ...input, organizationId: settingsOrganizationId(context) },
        })
    ),
    remove: settingsOperation(
      'write',
      z.strictObject({ userId: z.string().min(1) }),
      (context, input) =>
        removeOrganizationMember.execute({
          principal: context.principal,
          input: { ...input, organizationId: settingsOrganizationId(context) },
        })
    ),
    invite: settingsOperation(
      'write',
      z.strictObject({
        emails: batchWorkspaceInvitationBodySchema.shape.emails,
        membership: invitationMembershipSchema.extract(['admin', 'member']).default('member'),
      }),
      (context, input) =>
        sendOrganizationInvitationBatch.execute({
          principal: context.principal,
          input: { ...input, organizationId: settingsOrganizationId(context), workspaceIds: [] },
        })
    ),
    set_role: settingsOperation(
      'write',
      z.strictObject({ userId: z.string().min(1), role: organizationRoleSchema }),
      (context, input) =>
        updateOrganizationMember.execute({
          principal: context.principal,
          input: { ...input, organizationId: settingsOrganizationId(context) },
        })
    ),
  },
  'organization/workspaces': {
    retired_report: settingsOperation(
      'read',
      z.strictObject({ workspaceId: z.string().min(1).max(200) }),
      (context, input) =>
        readRetiredWorkspaceReport.execute({
          principal: context.principal,
          input: { ...input, organizationId: settingsOrganizationId(context) },
        })
    ),
    retired_report_items: settingsOperation(
      'read',
      z.strictObject({
        workspaceId: z.string().min(1).max(200),
        kind: z.enum(RETIRED_WORKSPACE_REPORT_KINDS),
        /** The `next` of the previous page; items resume after it in name order. */
        after: z.strictObject({ name: z.string().max(1000), id: z.string().max(200) }).optional(),
        limit: z.number().int().min(1).max(100).default(25),
      }),
      async (context, input) => {
        const page = await listRetiredWorkspaceReportItems.execute({
          principal: context.principal,
          input: {
            organizationId: settingsOrganizationId(context),
            workspaceId: input.workspaceId,
            kind: input.kind,
            sortOrder: 'asc',
            limit: input.limit,
            cursorKeys: input.after && [input.after.name, input.after.id],
          },
        })
        const last = page.data.at(-1)
        return {
          items: page.data,
          next: page.nextCursorKeys && last ? { name: last.name, id: last.id } : null,
        }
      }
    ),
  },
  'organization/requests': accessRequestSettingsActions,
  'organization/sim-links': simLinkSettingsActions,
  'organization/usage': {
    summary: settingsOperation(
      'read',
      organizationUsageSummaryQuerySchema.strict(),
      async (context, input) => {
        const { getOrganizationUsageSummary } =
          await import('@/ee/organization-usage/application/get-organization-usage-summary')
        return getOrganizationUsageSummary.execute({
          principal: context.principal,
          input: { ...dates(input), organizationId: settingsOrganizationId(context) },
        })
      }
    ),
    breakdown: settingsOperation(
      'read',
      organizationUsageBreakdownQuerySchema.strict(),
      async (context, input) => {
        const { getOrganizationUsageBreakdown } =
          await import('@/ee/organization-usage/application/get-organization-usage-breakdown')
        return projectSettingsUsageBreakdown(
          await getOrganizationUsageBreakdown.execute({
            principal: context.principal,
            input: { ...dates(input), organizationId: settingsOrganizationId(context) },
          })
        )
      }
    ),
    events: settingsOperation(
      'read',
      organizationUsageEventsQuerySchema.strict(),
      async (context, input) => {
        const { listOrganizationUsageEvents } =
          await import('@/ee/organization-usage/application/list-organization-usage-events')
        return listOrganizationUsageEvents.execute({
          principal: context.principal,
          input: { ...dates(input), organizationId: settingsOrganizationId(context) },
        })
      }
    ),
  },
}
