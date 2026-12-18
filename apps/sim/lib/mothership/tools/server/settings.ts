import { resolvePrincipalSubjectUserId } from '@sim/auth/principal'
import { z } from 'zod'
import {
  type MothershipSettingsInput,
  mothershipSettingsInputSchema,
} from '@/lib/api/contracts/mothership-settings'
import {
  updateOrganizationDataRetentionBodySchema,
  updateOrganizationSessionPolicyBodySchema,
} from '@/lib/api/contracts/organization'
import { updateUserProfileBodySchema } from '@/lib/api/contracts/user'
import {
  listOrganizationByokKeys,
  readInheritedByokStatus,
} from '@/lib/api-key/application/organization-byok-keys'
import { listPersonalApiKeys } from '@/lib/api-key/application/personal-api-keys'
import { listWorkspaceApiKeys } from '@/lib/api-key/application/workspace-api-keys'
import { listWorkspaceByokKeys } from '@/lib/api-key/application/workspace-byok-keys'
import { getOrganizationBillingSummary } from '@/lib/billing/application/organization-billing/get-organization-billing-summary'
import { getOrganizationUsageSummary } from '@/lib/billing/application/organization-usage/get-organization-usage-summary'
import { personalBillingPath } from '@/lib/billing/personal-billing-link'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { getOrganizationAccountsSettings } from '@/lib/credential-groups/application/organization-accounts'
import { isKnowledgeMemberAccessAvailable } from '@/lib/knowledge/access/availability'
import { listSlackSearchInstallations } from '@/lib/knowledge/application/slack-search/installations'
import { projectSlackSearchSettingsForTool } from '@/lib/knowledge/application/slack-search/settings-projection'
import {
  resolveSettingsContext,
  type SettingsContext,
} from '@/lib/mothership/application/settings-context'
import type { ResourceChange } from '@/lib/mothership/generated/resources'
import { inboxSettingsPatchSchema } from '@/lib/mothership/inbox/settings-input'
import type { BaseServerTool } from '@/lib/mothership/tools/server/base-tool'
import { readSettingsAccessRequests } from '@/lib/mothership/tools/server/settings-access-requests'
import { readSettingsUsageLimit } from '@/lib/mothership/tools/server/settings-billing'
import { readArchivedSettingsChats } from '@/lib/mothership/tools/server/settings-chats'
import {
  readSettingsGroups,
  readSettingsRoster,
} from '@/lib/mothership/tools/server/settings-collections'
import {
  parseSettingsArguments,
  settingsWorkspaceId,
} from '@/lib/mothership/tools/server/settings-operation'
import { settingsOperations } from '@/lib/mothership/tools/server/settings-operations'
import { readSettingsDomains } from '@/lib/mothership/tools/server/settings-security'
import { readSettingsSimLinks } from '@/lib/mothership/tools/server/settings-sim-links'
import { mapLegacyWorkspaceUrl } from '@/lib/navigation/legacy-redirects'
import { organizationRoutes, WORKSPACE_API_KEYS_PATH, workspacePath } from '@/lib/navigation/paths'
import {
  getOrganizationDataRetention,
  getOrganizationSessionPolicy,
  updateOrganizationDataRetention,
  updateOrganizationSessionPolicy,
} from '@/lib/organizations/application/configuration'
import {
  organizationSettingsPatchSchema,
  readOrganizationSettings,
  updateOrganizationSettings,
} from '@/lib/organizations/application/settings'
import { getViewerOrganizationId } from '@/lib/organizations/membership-read'
import { authorizeOrganizationSettingsSection } from '@/lib/settings/application/organization-section-access'
import { isOrganizationSettingsSection } from '@/lib/settings/section-availability'
import { type SettingsSection, settingsSections } from '@/lib/settings/sections'
import { isSimLinksEnabled } from '@/lib/sim-links/feature-flag'
import {
  delegatedAccountPreferencesSchema,
  updateCurrentUserPreferences,
  updateCurrentUserProfile,
} from '@/lib/users/application/preferences'
import {
  getCurrentUserProfileUseCase,
  getCurrentUserSettingsUseCase,
} from '@/lib/users/application/read-current-user'
import { listCustomBlockSettings } from '@/lib/workflows/custom-blocks/application/settings'
import { readInboxSettings, updateInboxSettings } from '@/lib/workspaces/application/inbox-settings'
import { readWorkspacePermissions } from '@/lib/workspaces/application/manage-permissions'
import {
  readWorkspaceIdentity,
  updateWorkspaceIdentity,
  workspaceIdentityPatchSchema,
} from '@/lib/workspaces/application/update-workspace'
import { projectDataDrainForTool } from '@/ee/data-drains/lib/application/tool-projection'
import { listDataDrains } from '@/ee/data-drains/lib/application/use-cases'

interface SettingAdapter {
  get(context: SettingsContext): Promise<unknown>
  schema?: z.ZodType
  update?(context: SettingsContext, changes: Record<string, unknown>): Promise<unknown>
  /** Whether the section exists for this target at all; a section that does not is never listed. */
  available?(context: SettingsContext): Promise<boolean>
}

function organizationInput(context: SettingsContext) {
  if (!context.organizationId) throw new OrchestrationError('not_found', 'Organization not found')
  return { organizationId: context.organizationId }
}

/** Shortening how long meetings are kept deletes them for good, so only the settings page does it. */
const dataRetentionPatchSchema = updateOrganizationDataRetentionBodySchema
  .omit({ meetingTranscriptRetentionHours: true, deletedMeetingRetentionHours: true })
  .strict()

/** Closed adapters call the same application operations as Settings; no route proxy or metadata patch. */
const adapters: Record<string, SettingAdapter> = {
  'workspace/general': {
    schema: workspaceIdentityPatchSchema,
    get: (context) =>
      readWorkspaceIdentity.execute({
        principal: context.principal,
        input: { workspaceId: settingsWorkspaceId(context) },
      }),
    update: async (context, changes) =>
      (
        await updateWorkspaceIdentity.execute({
          principal: context.principal,
          input: {
            workspaceId: settingsWorkspaceId(context),
            patch: workspaceIdentityPatchSchema.parse(changes),
          },
        })
      ).identity,
  },
  'workspace/custom-blocks': {
    get: (context) =>
      listCustomBlockSettings.execute({
        principal: context.principal,
        input: { workspaceId: settingsWorkspaceId(context) },
      }),
  },
  'account/billing': { get: readSettingsUsageLimit },
  'organization/sso': { get: readSettingsDomains },
  'workspace/inbox': {
    schema: inboxSettingsPatchSchema.strict(),
    get: (context) =>
      readInboxSettings.execute({
        principal: context.principal,
        input: { workspaceId: settingsWorkspaceId(context) },
      }),
    update: (context, changes) =>
      updateInboxSettings.execute({
        principal: context.principal,
        input: {
          workspaceId: settingsWorkspaceId(context),
          patch: inboxSettingsPatchSchema.strict().parse(changes),
        },
      }),
  },
  'workspace/recently-deleted': { get: readArchivedSettingsChats },
  'organization/recently-deleted': { get: readArchivedSettingsChats },
  'workspace/byok': {
    get: async (context) => {
      const args = {
        principal: context.principal,
        input: { workspaceId: settingsWorkspaceId(context) },
      }
      const [owned, inherited] = await Promise.all([
        listWorkspaceByokKeys.execute(args),
        readInheritedByokStatus.execute(args),
      ])
      return { ...owned, ...inherited }
    },
  },
  'account/api-keys': {
    get: (context) => listPersonalApiKeys.execute({ principal: context.principal, input: {} }),
  },
  'workspace/api-keys': {
    get: (context) =>
      listWorkspaceApiKeys.execute({
        principal: context.principal,
        input: { workspaceId: settingsWorkspaceId(context) },
      }),
  },
  'organization/byok': {
    get: (context) =>
      listOrganizationByokKeys.execute({
        principal: context.principal,
        input: organizationInput(context),
      }),
  },
  'organization/search-slack': {
    get: async (context) =>
      projectSlackSearchSettingsForTool(
        await listSlackSearchInstallations.execute({
          principal: context.principal,
          input: organizationInput(context),
        })
      ),
  },
  'workspace/teammates': {
    get: (context) =>
      readWorkspacePermissions.execute({
        principal: context.principal,
        input: { workspaceId: settingsWorkspaceId(context) },
      }),
  },
  'organization/connected-accounts': {
    get: (context) =>
      getOrganizationAccountsSettings.execute({
        principal: context.principal,
        input: organizationInput(context),
      }),
  },
  'organization/data-drains': {
    get: async (context) => ({
      drains: (
        await listDataDrains.execute({
          principal: context.principal,
          input: { ...organizationInput(context), limit: 100 },
        })
      ).map(projectDataDrainForTool),
    }),
  },
  'organization/access-control': { get: readSettingsGroups },
  'organization/billing': {
    get: (context) =>
      getOrganizationBillingSummary.execute({
        principal: context.principal,
        input: organizationInput(context),
      }),
  },
  'organization/usage': {
    get: (context) =>
      getOrganizationUsageSummary.execute({
        principal: context.principal,
        input: { ...organizationInput(context), preset: 'current-period', timezone: 'UTC' },
      }),
  },
  'account/profile': {
    schema: updateUserProfileBodySchema.strict(),
    get: ({ principal }) => getCurrentUserProfileUseCase.execute({ principal, input: {} }),
    update: ({ principal }, changes) =>
      updateCurrentUserProfile.execute({
        principal,
        input: updateUserProfileBodySchema.strict().parse(changes),
      }),
  },
  'account/preferences': {
    schema: delegatedAccountPreferencesSchema,
    get: ({ principal }) => getCurrentUserSettingsUseCase.execute({ principal, input: {} }),
    update: ({ principal }, changes) =>
      updateCurrentUserPreferences.execute({
        principal,
        input: delegatedAccountPreferencesSchema.parse(changes),
      }),
  },
  'organization/general': {
    schema: organizationSettingsPatchSchema,
    get: (context) =>
      readOrganizationSettings.execute({
        principal: context.principal,
        input: organizationInput(context),
      }),
    update: (context, changes) =>
      updateOrganizationSettings.execute({
        principal: context.principal,
        input: {
          ...organizationInput(context),
          patch: organizationSettingsPatchSchema.parse(changes),
        },
      }),
  },
  'organization/members': { get: readSettingsRoster },
  'organization/requests': { get: (context) => readSettingsAccessRequests(context) },
  'organization/sim-links': {
    available: (context) => isSimLinksEnabled(organizationInput(context).organizationId),
    get: (context) => readSettingsSimLinks(context),
  },
  'organization/security': {
    schema: updateOrganizationSessionPolicyBodySchema.strict(),
    get: (context) =>
      getOrganizationSessionPolicy.execute({
        principal: context.principal,
        input: organizationInput(context),
      }),
    update: async (context, changes) =>
      (
        await updateOrganizationSessionPolicy.execute({
          principal: context.principal,
          input: {
            ...organizationInput(context),
            settings: updateOrganizationSessionPolicyBodySchema.strict().parse(changes),
          },
        })
      ).data,
  },
  'organization/data-retention': {
    schema: dataRetentionPatchSchema,
    get: (context) =>
      getOrganizationDataRetention.execute({
        principal: context.principal,
        input: organizationInput(context),
      }),
    update: async (context, changes) =>
      (
        await updateOrganizationDataRetention.execute({
          principal: context.principal,
          input: {
            ...organizationInput(context),
            settings: dataRetentionPatchSchema.parse(changes),
          },
        })
      ).data,
  },
}

/**
 * Where an account section opens in the product: personal API keys in the viewer's most recent
 * workspace, their own plan where they manage it, the rest in their organization's Settings.
 */
async function accountSetupUrl(
  sectionId: string,
  uiSection: string,
  userId: string | undefined
): Promise<string | undefined> {
  if (sectionId === 'api-keys') return WORKSPACE_API_KEYS_PATH
  if (!userId) return undefined
  if (sectionId === 'billing') return personalBillingPath(userId)
  const organizationId = await getViewerOrganizationId(userId)
  return organizationId ? organizationRoutes(organizationId).settingsSection(uiSection) : undefined
}

/**
 * Where a workspace section opens: its Settings page, except Recently deleted, whose page moved to
 * the viewer's organization Settings, opened on this workspace. Without an organization yet, the
 * old page redirects there once the shell provisions one.
 */
async function workspaceSetupUrl(context: SettingsContext, uiSection: string): Promise<string> {
  const workspaceId = settingsWorkspaceId(context)
  const page = workspacePath(workspaceId, `settings/${uiSection}`)
  const userId = resolvePrincipalSubjectUserId(context.principal)
  if (uiSection !== 'recently-deleted' || !userId) return page
  return (
    mapLegacyWorkspaceUrl({
      workspaceId,
      segments: ['settings', uiSection],
      query: new URLSearchParams(),
      organizationId: await getViewerOrganizationId(userId),
    }) ?? page
  )
}

async function describeSection(context: SettingsContext, section: SettingsSection) {
  if (
    context.scope === 'organization' &&
    section.id === 'sim-links' &&
    !(await isSimLinksEnabled(organizationInput(context).organizationId))
  )
    return null
  const adapter = adapters[`${context.scope}/${section.id}`]
  if (adapter?.available && !(await adapter.available(context))) return null
  const uiSection =
    context.scope === 'organization' &&
    section.id === 'connected-accounts' &&
    (await isKnowledgeMemberAccessAvailable({
      organizationId: organizationInput(context).organizationId,
    }))
      ? 'integrations'
      : section.uiSection
  if (context.scope === 'organization' && uiSection) {
    const userId = resolvePrincipalSubjectUserId(context.principal)
    if (
      isOrganizationSettingsSection(uiSection) &&
      (!userId ||
        !(await authorizeOrganizationSettingsSection({
          organizationId: organizationInput(context).organizationId,
          userId,
          section: uiSection,
        })))
    )
      return null
  }
  const setupUrl = !uiSection
    ? undefined
    : context.scope === 'organization'
      ? organizationRoutes(organizationInput(context).organizationId).settingsSection(uiSection)
      : context.scope === 'workspace'
        ? await workspaceSetupUrl(context, uiSection)
        : await accountSetupUrl(
            section.id,
            uiSection,
            resolvePrincipalSubjectUserId(context.principal)
          )
  return {
    ...section,
    ...(setupUrl ? { setupUrl } : {}),
    actions: [
      'open',
      'get',
      ...(adapter?.update ? ['update'] : []),
      ...(settingsOperations[`${context.scope}/${section.id}`] ? ['execute'] : []),
    ],
    ...(section.cli
      ? {
          cliScope:
            'Workspace commands require the explicit target in organization chat. Read reference for exact options.',
        }
      : {}),
    ...(context.scope === 'organization' && section.id === 'integrations'
      ? { tool: 'search_sources' }
      : {}),
  }
}

function settingsRefresh(context: SettingsContext, section: string): ResourceChange[] {
  return [
    {
      op: 'refresh',
      resource: {
        type: 'settings',
        scope: context.scope,
        id: section,
        ...(context.scope === 'workspace' ? { workspaceId: settingsWorkspaceId(context) } : {}),
        ...(context.scope === 'organization' ? organizationInput(context) : {}),
      },
    },
  ]
}

export const settingsServerTool: BaseServerTool<MothershipSettingsInput> = {
  name: 'settings',
  inputSchema: mothershipSettingsInputSchema,
  writes: (input) =>
    input.action === 'update' ||
    (input.action === 'execute' &&
      settingsOperations[`${input.scope}/${input.section}`]?.[input.operation]?.effect === 'write'),
  async execute(raw, context) {
    const input = mothershipSettingsInputSchema.parse(raw)
    const target = await resolveSettingsContext(input.scope, context, input.workspaceId)
    context?.abortSignal?.throwIfAborted()
    context?.userStopSignal?.throwIfAborted()
    if (input.action === 'list')
      return {
        scope: input.scope,
        sections: (
          await Promise.all(
            settingsSections[input.scope].map((section) => describeSection(target, section))
          )
        ).filter((section) => section !== null),
        permissions:
          'Listed sections are discovery, not access grants. Selected operations recheck current roles, entitlements and policies.',
      }
    const section = settingsSections[input.scope].find(
      (candidate) => candidate.id === input.section
    )
    if (!section)
      throw new OrchestrationError(
        'validation',
        'Unknown settings section; use list to discover supported sections'
      )
    const description = await describeSection(target, section)
    if (!description)
      throw new OrchestrationError(
        'forbidden',
        'This settings section is unavailable for your current organization access'
      )
    if (input.action === 'open') return { ...description, status: 'requires_user_setup' }
    const adapter = adapters[`${input.scope}/${input.section}`]
    const operations = settingsOperations[`${input.scope}/${input.section}`]
    if (input.action === 'execute' || input.action === 'describe') {
      const operation =
        operations && Object.hasOwn(operations, input.operation)
          ? operations[input.operation]
          : undefined
      if (!operation)
        throw new OrchestrationError(
          'validation',
          'Unknown operation for this settings section; use get to see available operations'
        )
      if (input.action === 'describe')
        return {
          scope: input.scope,
          section: input.section,
          operation: input.operation,
          inputSchema: z.toJSONSchema(operation.inputSchema, { target: 'draft-7', io: 'input' }),
        }
      return {
        scope: input.scope,
        section: input.section,
        operation: input.operation,
        result: await operation.execute(target, input.input),
        ...(operation.effect === 'write'
          ? { resources: settingsRefresh(target, input.section) }
          : {}),
      }
    }
    if (input.action === 'get')
      return {
        ...description,
        ...(adapter ? { value: await adapter.get(target) } : {}),
        ...(adapter?.schema
          ? { updateSchema: z.toJSONSchema(adapter.schema, { target: 'draft-7', io: 'input' }) }
          : {}),
        ...(operations
          ? {
              operations: Object.keys(operations),
              operationSchemas: 'Use describe with one operation name for its exact inputs.',
            }
          : {}),
      }
    if (!adapter?.update)
      throw new OrchestrationError(
        'validation',
        'This section uses the operation or setup flow returned by get'
      )
    if (adapter.schema) parseSettingsArguments(adapter.schema, input.changes)
    if (Object.keys(input.changes).length === 0)
      throw new OrchestrationError('validation', 'Provide at least one changed setting')
    return {
      scope: input.scope,
      section: input.section,
      status: 'updated',
      value: await adapter.update(target, input.changes),
      resources: settingsRefresh(target, input.section),
    }
  },
}
