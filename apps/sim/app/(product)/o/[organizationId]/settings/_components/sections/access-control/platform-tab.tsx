'use client'

import { SearchField } from '@sim/emcn/search-field'
import { ControlBar } from '@/app/(product)/_components/control-bar/control-bar'
import { SettingsList } from '@/app/(product)/_components/settings-parts/settings-list'
import { SectionStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import { SettingsSection } from '@/app/(product)/_components/settings-parts/settings-section'
import { SwitchRow } from '@/app/(product)/_components/settings-parts/switch-row'
import {
  CHAT_DEPLOY_AUTH_TYPE_OPTIONS,
  type EditorModel,
  FILE_SHARE_AUTH_TYPE_OPTIONS,
  featurePermissionGrid,
  isFeatureInertForGroup,
  matchesStatusFilter,
  type PermissionStatusFilter,
  platformFeatureSections,
  searchPlatformFeatures,
} from '@/app/(product)/_lib/data/access-control'
import {
  OAuthAppAllowlist,
  type OAuthAppAllowlistProps,
} from '@/app/(product)/o/[organizationId]/settings/_components/sections/access-control/oauth-app-allowlist'
import {
  PermissionBulkSelect,
  type PermissionControls,
  PermissionGrid,
  type PermissionGridItem,
  PlatformPermissionRow,
  StatusFilter,
} from '@/app/(product)/o/[organizationId]/settings/_components/sections/access-control/permission-rows'
import { ProjectIssueRestrictions } from '@/app/(product)/o/[organizationId]/settings/_components/sections/access-control/project-issue-restrictions'

/** Whether a workspace admin's invitations become requests an organization admin approves. */
interface InvitationApprovalProps {
  required: boolean
  /** The organization's access requests are off, so approval leaves only its admins adding people. */
  requestsOff: boolean
  onChange: (required: boolean) => void
}

interface PlatformTabProps {
  organizationId: string
  projectsEnabled: boolean
  isDefaultGroup: boolean
  /** Config keys of features this organization is not offered. */
  unavailableFeatures: readonly string[]
  model: EditorModel
  controls: PermissionControls
  deniedProjectIssues: string[]
  /** The apps OAuth app access lets members connect, edited inside that feature's row. */
  oauthApps: OAuthAppAllowlistProps
  /** Edited inside the Invitations feature's row. */
  invitationApproval: InvitationApprovalProps
  search: string
  deferredSearch: string
  status: PermissionStatusFilter
  onSearchChange: (search: string) => void
  onStatusChange: (status: PermissionStatusFilter) => void
  onDeniedProjectIssuesChange: (projectIds: string[]) => void
}

/** A feature's nested choices, for the features that govern a set of modes or connectors. */
function FeatureGrid({
  featureId,
  model,
  controls,
}: {
  featureId: string
  model: EditorModel
  controls: PermissionControls
}) {
  const kind = featurePermissionGrid(featureId)
  if (!kind) return null
  const connectors = kind === 'knowledge_connector'
  const items: PermissionGridItem[] =
    kind === 'knowledge_connector'
      ? model.knowledgeConnectors.map(({ value, label }) => ({
          id: value,
          label,
          target: { kind, id: value },
        }))
      : (kind === 'chat_deploy_auth'
          ? CHAT_DEPLOY_AUTH_TYPE_OPTIONS
          : FILE_SHARE_AUTH_TYPE_OPTIONS
        ).map(({ value, label }) => ({ id: value, label, target: { kind, id: value } }))
  return (
    <PermissionGrid
      items={items}
      searchLabel={connectors ? 'Search connectors…' : 'Search authentication modes…'}
      emptyLabel={connectors ? 'No connectors available' : 'No modes available'}
      controls={controls}
    />
  )
}

/** Platform features by category, and the Project issues the group restricts. */
export function PlatformTab({
  organizationId,
  projectsEnabled,
  isDefaultGroup,
  unavailableFeatures,
  model,
  controls,
  deniedProjectIssues,
  oauthApps,
  search,
  deferredSearch,
  status,
  onSearchChange,
  onStatusChange,
  onDeniedProjectIssuesChange,
  invitationApproval,
}: PlatformTabProps) {
  const features = searchPlatformFeatures(deferredSearch).filter(
    (feature) =>
      !unavailableFeatures.includes(feature.configKey) &&
      matchesStatusFilter(
        status,
        controls.getState({ kind: 'feature', configKey: feature.configKey })
      )
  )
  const sections = platformFeatureSections(features)
  const editable = features.filter(
    (feature) =>
      !isFeatureInertForGroup(feature, isDefaultGroup) &&
      !controls.isInherited({ kind: 'feature', configKey: feature.configKey })
  )
  return (
    <SectionStack>
      <ControlBar
        search={
          <SearchField
            variant='quiet'
            label='Search features'
            placeholder='Search features…'
            value={search}
            onValueChange={onSearchChange}
          />
        }
      >
        <StatusFilter value={status} onChange={onStatusChange} />
        <PermissionBulkSelect
          targets={editable.map((feature) => ({ kind: 'feature', configKey: feature.configKey }))}
          controls={controls}
        />
      </ControlBar>
      {sections.length === 0 && (
        <SettingsList title='Features' empty={{ title: 'No matching features' }} />
      )}
      {sections.map(({ category, features: rows }) => (
        <SettingsSection key={category} title={category}>
          {rows.map((feature) => {
            const grid = featurePermissionGrid(feature.id)
            const appList = feature.configKey === 'disableOAuthAppAccess'
            const invitations = feature.configKey === 'disableInvitations'
            return (
              <PlatformPermissionRow
                key={feature.id}
                feature={feature}
                inert={isFeatureInertForGroup(feature, isDefaultGroup)}
                detailsLabel={
                  appList
                    ? 'Apps'
                    : invitations
                      ? 'Approval'
                      : grid === 'knowledge_connector'
                        ? 'Connectors'
                        : 'Authentication modes'
                }
                controls={controls}
              >
                {appList ? (
                  <OAuthAppAllowlist
                    value={oauthApps.value}
                    savedValue={oauthApps.savedValue}
                    personalApiKeysAllowed={oauthApps.personalApiKeysAllowed}
                    blocked={oauthApps.blocked}
                    onChange={oauthApps.onChange}
                  />
                ) : invitations ? (
                  <SwitchRow
                    label='Invites need approval'
                    description={
                      invitationApproval.required && invitationApproval.requestsOff
                        ? 'Access requests are turned off, so only organization admins can add people'
                        : 'Invites from this group go to an organization admin to approve'
                    }
                    checked={invitationApproval.required}
                    onCheckedChange={invitationApproval.onChange}
                  />
                ) : (
                  grid && <FeatureGrid featureId={feature.id} model={model} controls={controls} />
                )}
              </PlatformPermissionRow>
            )
          })}
        </SettingsSection>
      ))}
      <ProjectIssueRestrictions
        organizationId={organizationId}
        projectsEnabled={projectsEnabled}
        value={deniedProjectIssues}
        onChange={onDeniedProjectIssuesChange}
      />
    </SectionStack>
  )
}
