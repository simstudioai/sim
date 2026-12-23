'use client'

import { useState } from 'react'
import {
  ChipConfirmModal,
  ChipCopyInput,
  ChipTabs,
  ChipTextarea,
  EmptyLine,
  Switch,
} from '@sim/emcn'
import { Clock, Share } from '@sim/emcn/icons'
import { useRouter } from 'next/navigation'
import { useQueryState } from 'nuqs'
import { saveDiscardActions } from '@/components/settings/save-discard-actions'
import type { SettingsAction } from '@/components/settings/settings-header'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { leaveToSettingsPage } from '@/components/settings/use-settings-browser-navigation'
import { isApiClientError, isBlockingQueryError } from '@/lib/api/client/errors'
import {
  AddPeopleModal,
  CredentialMembersSection,
  DetailSection,
  useCredentialDetailForm,
} from '@/app/workspace/[workspaceId]/components/credential-detail'
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { SecretValueField } from '@/app/workspace/[workspaceId]/settings/components/secrets/components/secret-value-field'
import { useSecretValue } from '@/app/workspace/[workspaceId]/settings/components/secrets/hooks/use-secret-value'
import {
  SettingsField,
  SettingsRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { SecretReferencesPanel } from '@/app/workspace/[workspaceId]/settings/secrets/[credentialId]/components/secret-references-panel'
import { SecretUsagePanel } from '@/app/workspace/[workspaceId]/settings/secrets/[credentialId]/components/secret-usage-panel'
import {
  secretDetailViewParam,
  secretDetailViewUrlKeys,
  secretUsageTabParam,
  secretUsageTabUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/secrets/[credentialId]/search-params'
import { useDeleteWorkspaceCredential, useWorkspaceCredential } from '@/hooks/queries/credentials'

interface SecretDetailProps {
  workspaceId: string
  credentialId: string
}

/** Logs leads: it is the default tab, and what "View usage" opened before References existed. */
const SECRET_USAGE_TABS = [
  { value: 'logs', label: 'Logs' },
  { value: 'references', label: 'References' },
] as const

export function SecretDetail({ workspaceId, credentialId }: SecretDetailProps) {
  const secretsHref = `/workspace/${workspaceId}/settings/secrets`
  const router = useRouter()

  const credentialQuery = useWorkspaceCredential(credentialId)
  const { isPending, error, isFetching, refetch } = credentialQuery
  const credential =
    (isBlockingQueryError(credentialQuery) ? undefined : credentialQuery.data) ?? null
  const isAdmin = credential?.role === 'admin'
  const isPersonal = credential?.type === 'env_personal'

  const [isShareModalOpen, setIsShareModalOpen] = useState(false)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const deleteCredential = useDeleteWorkspaceCredential(workspaceId)
  const [view, setView] = useQueryState(secretDetailViewParam.key, {
    ...secretDetailViewParam.parser,
    ...secretDetailViewUrlKeys,
  })
  const [usageTab, setUsageTab] = useQueryState(secretUsageTabParam.key, {
    ...secretUsageTabParam.parser,
    ...secretUsageTabUrlKeys,
  })

  const valueField = useSecretValue({ workspaceId, credential })

  /**
   * Description is workspace-only because `env_personal` credentials are
   * per-workspace mirrors of one user-global secret, so one saved here would
   * exist in this workspace alone — and a personal secret has no teammates to
   * inform. Gates the write and the render alike, so the two cannot disagree.
   */
  const isWorkspaceSecretAdmin = isAdmin && !isPersonal

  const form = useCredentialDetailForm({
    credential,
    isAdmin: isWorkspaceSecretAdmin,
    backHref: secretsHref,
    section: valueField,
  })

  const back = { onSelect: () => leaveToSettingsPage(router, secretsHref) }

  const canEditValue = valueField.canEdit && !valueField.isConflicted

  /**
   * Usage names workflows, people, and run ids — the same slice value masking withholds — so
   * it is gated on the same predicate that reveals the value: admin of a workspace secret,
   * owner of a personal one. `canEdit` is exactly that predicate. Deliberately not
   * `canEditValue`: a personal secret shadowed by a workspace variable is read-only, but it
   * is still its owner's to audit.
   *
   * A member who cannot see it gets a disabled chip rather than no chip, so the capability is
   * discoverable and the reason is stated instead of silently missing.
   */
  const canViewUsage = valueField.canEdit

  /** Deleting takes the same right as editing the value: admin of a workspace secret, owner of a personal one. */
  const canDelete = valueField.canEdit

  const handleConfirmDelete = async () => {
    if (!credential) return
    await deleteCredential.mutateAsync(credential.id)
    form.discard()
    router.replace(secretsHref)
  }

  const actions: SettingsAction[] = credential
    ? [
        ...(canViewUsage
          ? [
              {
                id: 'usage',
                label: 'View usage',
                icon: Clock,
                onSelect: () => void setView('usage'),
              },
            ]
          : []),
        ...(isWorkspaceSecretAdmin
          ? [
              {
                id: 'share',
                label: 'Share',
                icon: Share,
                onSelect: () => setIsShareModalOpen(true),
              },
            ]
          : []),
        ...(isWorkspaceSecretAdmin || canEditValue
          ? saveDiscardActions({
              dirty: form.isDirty,
              saving: form.isSaving,
              onSave: form.save,
              onDiscard: form.discard,
            })
          : []),
        ...(canDelete
          ? [
              deleteAction(() => setShowDeleteConfirm(true), {
                label: deleteCredential.isPending ? 'Deleting…' : 'Delete',
                disabled: deleteCredential.isPending,
              }),
            ]
          : []),
      ]
    : []

  if (isPending && !credential) {
    return <SettingsPanel back={back} />
  }

  /**
   * A failed load is not a missing secret. Every outcome used to render "Secret not found",
   * so a permission failure or an unreachable API was indistinguishable from a deleted
   * credential — and the one message sent you looking for the wrong problem.
   */
  const errorStatus = isApiClientError(error) ? error.status : undefined
  const loadErrorState =
    error && errorStatus !== 404 ? (
      errorStatus === 403 ? (
        <EmptyLine>You do not have access to this secret</EmptyLine>
      ) : (
        <SettingsQueryErrorState
          error={error}
          fallback="Couldn't load this secret"
          isRetrying={isFetching}
          onRetry={() => void refetch()}
        />
      )
    ) : null

  if (!credential) {
    return (
      <SettingsPanel back={back}>
        {loadErrorState ?? <EmptyLine>Secret not found</EmptyLine>}
      </SettingsPanel>
    )
  }

  /**
   * Usage is a destination reached from the header, the same shape as the Forks tab's
   * "See activity" — it replaces the secret rather than expanding inside it, so the two
   * readings never compete for the same column. Back returns with `replace`, since opening
   * already pushed, and clears the tab in the same batched write so no `?usage-tab=` lingers
   * on the secret's own URL.
   */
  if (canViewUsage && view === 'usage') {
    const secretName = credential.envKey || ''
    const scope = isPersonal ? 'personal' : 'workspace'
    return (
      <SettingsPanel
        back={{
          onSelect: () => {
            void setView(null, { history: 'replace' })
            void setUsageTab(null, { history: 'replace' })
          },
        }}
        title={`${credential.envKey || credential.displayName} usage`}
      >
        {loadErrorState}
        <ChipTabs
          aria-label='Secret usage views'
          options={SECRET_USAGE_TABS}
          value={usageTab}
          onChange={(value) => void setUsageTab(value)}
        />
        {usageTab === 'references' ? (
          <SecretReferencesPanel
            workspaceId={workspaceId}
            secretName={secretName}
            shadowed={valueField.isConflicted}
          />
        ) : (
          <SecretUsagePanel workspaceId={workspaceId} secretName={secretName} scope={scope} />
        )}
      </SettingsPanel>
    )
  }

  return (
    <>
      <SettingsPanel
        back={back}
        title={credential.envKey || credential.displayName}
        meta={
          isPersonal && valueField.isConflicted ? 'Overridden by a workspace secret' : undefined
        }
        actions={actions}
      >
        {loadErrorState}
        <DetailSection title='Details'>
          <SettingsField label='Key'>
            <ChipCopyInput value={credential.envKey || ''} copyLabel='Copy key' />
          </SettingsField>
          <SettingsField label='Value'>
            <SecretValueField
              value={valueField.value}
              onChange={valueField.setValue}
              canEdit={valueField.canEdit}
              canReveal={!isPersonal && credential.unredacted}
              unmasked={valueField.isConflicted}
              readOnly={valueField.isConflicted}
            />
          </SettingsField>
          {!isPersonal && (
            <SettingsField label='Description'>
              <ChipTextarea
                id='secret-description'
                rows={4}
                value={form.descriptionDraft}
                onChange={(event) => form.setDescriptionDraft(event.target.value)}
                maxLength={500}
                autoComplete='off'
                data-lpignore='true'
                viewOnly={!isWorkspaceSecretAdmin}
              />
            </SettingsField>
          )}
        </DetailSection>

        {!isPersonal && (
          <DetailSection title='Visibility'>
            <SettingsRow
              htmlFor='secret-unredacted'
              label='Show value in logs and Chat'
              description="Anyone who can see this workspace's runs can read the value in logs, Chat, the API, and shared log links"
            >
              <Switch
                id='secret-unredacted'
                checked={form.unredactedDraft}
                onCheckedChange={form.setUnredactedDraft}
                disabled={!isWorkspaceSecretAdmin}
              />
            </SettingsRow>
          </DetailSection>
        )}

        {!isPersonal && (
          <CredentialMembersSection
            credentialId={credential.id}
            credentialName={credential.displayName}
            isAdmin={isAdmin}
            leaveHref={secretsHref}
          />
        )}
      </SettingsPanel>

      {!isPersonal && (
        <AddPeopleModal
          credentialId={credential.id}
          kind='secret'
          name={credential.displayName}
          open={isShareModalOpen}
          onOpenChange={setIsShareModalOpen}
        />
      )}

      <ChipConfirmModal
        open={showDeleteConfirm}
        onOpenChange={setShowDeleteConfirm}
        title='Delete secret'
        text={[
          { text: credential.envKey || credential.displayName, bold: true },
          ' stops resolving in every workflow that uses it. This cannot be undone',
        ]}
        confirm={{
          label: 'Delete',
          onClick: handleConfirmDelete,
          pendingLabel: 'Deleting…',
        }}
      />
    </>
  )
}
