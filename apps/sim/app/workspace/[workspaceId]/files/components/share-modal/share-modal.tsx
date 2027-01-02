'use client'

import { useState } from 'react'
import { Chip, ChipConfirmModal, ChipModalField, toast, useCopyToClipboard } from '@sim/emcn'
import { Check, Link } from '@sim/emcn/icons'
import { generateShortId } from '@sim/utils/id'
import { QueryLoadError } from '@/components/resource-states'
import { ShareDialog, ShareDialogAccess } from '@/components/share-dialog'
import { GeneratedPasswordInput } from '@/components/ui/generated-password-input'
import { toastError } from '@/lib/api/client/error-toast'
import type { ShareAuthType, ShareRecord } from '@/lib/api/contracts/public-shares'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { validateAllowlistEntry } from '@/lib/messaging/email/validation'
import { SimLinkChip } from '@/app/o/[organizationId]/links/sim-link-shortcut'
import { useFileShare, useUpsertFileShare } from '@/hooks/queries/public-shares'
import { usePermissionConfig } from '@/hooks/use-permission-config'

interface ShareModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
  fileId: string
  fileName: string
  /** Share state already known from the file row, used as the initial value to avoid flicker. */
  initialShare?: ShareRecord | null
}

const ACCESS_LABELS: Record<ShareAuthType, string> = {
  public: 'Public',
  password: 'Password',
  email: 'Email',
  sso: 'SSO',
}

const PRIMARY_ACTION_LABELS = {
  share: { idle: 'Share', pending: 'Sharing…' },
  update: { idle: 'Update', pending: 'Updating…' },
  unshare: { idle: 'Unshare', pending: 'Unsharing…' },
} as const

const PRIMARY_ACTION_SUCCESS_MESSAGES = {
  share: 'File shared',
  update: 'Sharing updated',
  unshare: 'File unshared',
} as const

/** Stable identity so the emails field's reconcile effect no-ops while unset. */
const EMPTY_EMAILS: string[] = []

function savedMode(share: ShareRecord | null): ShareAuthType {
  return share?.authType ?? 'public'
}

export function ShareModal({
  open,
  onOpenChange,
  workspaceId,
  fileId,
  fileName,
  initialShare,
}: ShareModalProps) {
  const shareQuery = useFileShare(workspaceId, fileId, { enabled: open })
  const { data: share, isError: isShareError, isFetchedAfterMount } = shareQuery
  const { isCapabilityAllowed } = usePermissionConfig()
  const upsertShare = useUpsertFileShare()
  const { copied, copy } = useCopyToClipboard()
  const { features } = useDeploymentShape()

  const shareReadReady = isFetchedAfterMount && !isShareError
  const saved = shareReadReady ? (share ?? null) : (share ?? initialShare ?? null)
  const savedAccessMode = savedMode(saved)

  const [draftMode, setDraftMode] = useState<ShareAuthType | null>(null)
  const [draftPassword, setDraftPassword] = useState('')
  const [draftEmails, setDraftEmails] = useState<string[] | null>(null)
  const [unshareConfirmOpen, setUnshareConfirmOpen] = useState(false)
  const effectiveMode = draftMode ?? savedAccessMode
  const effectiveEmails = draftEmails ?? saved?.allowedEmails ?? EMPTY_EMAILS

  const isAuthTypeAllowed = (mode: ShareAuthType) =>
    isCapabilityAllowed('file_share.auth_mode', mode)

  const ssoEnabled = features.sso || savedAccessMode === 'sso'
  const candidateAuthTypes: ShareAuthType[] = [
    'public',
    'password',
    'email',
    ...(ssoEnabled ? (['sso'] as const) : []),
  ]
  const accessModes = candidateAuthTypes.filter(
    (mode) => isAuthTypeAllowed(mode) || mode === savedAccessMode
  )

  const modeDisallowed = !isAuthTypeAllowed(effectiveMode)
  const enableBlockedByPolicy = !isCapabilityAllowed('file_share.publish') || modeDisallowed

  const passwordMissing =
    effectiveMode === 'password' && !saved?.hasPassword && draftPassword.trim().length === 0
  const emailsMissing =
    (effectiveMode === 'email' || effectiveMode === 'sso') && effectiveEmails.length === 0

  const emailsDirty =
    draftEmails !== null &&
    JSON.stringify(draftEmails) !== JSON.stringify(saved?.allowedEmails ?? [])
  const isDirty =
    (draftMode !== null && draftMode !== savedAccessMode) ||
    (effectiveMode === 'password' && draftPassword.length > 0) ||
    ((effectiveMode === 'email' || effectiveMode === 'sso') && emailsDirty)
  const primaryAction = saved?.isActive ? (isDirty ? 'update' : 'unshare') : 'share'
  const isUnshareAction = primaryAction === 'unshare'
  const primaryActionPending = upsertShare.isPending || (isUnshareAction && unshareConfirmOpen)
  const primaryLabel =
    PRIMARY_ACTION_LABELS[primaryAction][primaryActionPending ? 'pending' : 'idle']

  const resetDraft = () => {
    setDraftMode(null)
    setDraftPassword('')
    setDraftEmails(null)
  }

  const handleClose = () => {
    setUnshareConfirmOpen(false)
    resetDraft()
    onOpenChange(false)
  }

  const submitPrimaryAction = () => {
    if (!shareReadReady || upsertShare.isPending) return

    const base = { workspaceId, fileId, token: saved ? undefined : generateShortId() }
    const vars =
      effectiveMode === 'password'
        ? {
            ...base,
            isActive: true as const,
            authType: 'password' as const,
            password: draftPassword.trim() || undefined,
          }
        : effectiveMode === 'email' || effectiveMode === 'sso'
          ? {
              ...base,
              isActive: true as const,
              authType: effectiveMode,
              allowedEmails: effectiveEmails,
            }
          : { ...base, isActive: true as const, authType: 'public' as const }

    upsertShare.mutate(vars, {
      onSuccess: () => {
        toast.success(PRIMARY_ACTION_SUCCESS_MESSAGES[primaryAction])
        resetDraft()
      },
      onError: (error) => toastError("Couldn't update sharing", error),
    })
  }

  const unshare = async () => {
    await upsertShare.mutateAsync({ workspaceId, fileId, isActive: false })
    toast.success(PRIMARY_ACTION_SUCCESS_MESSAGES.unshare)
    resetDraft()
  }

  const handlePrimaryAction = () => {
    if (isUnshareAction) {
      setUnshareConfirmOpen(true)
      return
    }
    submitPrimaryAction()
  }

  const accessHint = (() => {
    if (modeDisallowed) return 'An admin disabled this sharing method'
    if (enableBlockedByPolicy) return 'An admin disabled public sharing for this workspace'
    if (effectiveMode === 'password')
      return 'Anyone with the link and the password can view and download this file'
    if (effectiveMode === 'email')
      return 'Only allowed emails can access this file after a one-time code'
    if (effectiveMode === 'sso') return 'Only allowed emails signed in via SSO can access this file'
    return saved?.isActive && !isDirty
      ? 'Anyone with the link can view and download this file'
      : `${saved?.isActive ? 'Update' : 'Share'} to make this file accessible to anyone with the link`
  })()

  return (
    <>
      <ShareDialog
        open={open}
        onClose={handleClose}
        kind='file'
        name={fileName}
        pending={upsertShare.isPending}
        defaultAction={isUnshareAction ? 'none' : 'primary'}
        secondaryActions={
          saved?.isActive && saved.url
            ? [
                {
                  custom: (
                    <Chip
                      edge='start'
                      leftIcon={copied ? Check : Link}
                      onClick={() =>
                        void copy(saved.url).then((ok) => {
                          if (!ok) toast.error("Couldn't copy link")
                        })
                      }
                    >
                      {copied ? 'Copied' : 'Copy link'}
                    </Chip>
                  ),
                },
                {
                  custom: <SimLinkChip url={saved.url} title={fileName.replace(/\.[^.]+$/, '')} />,
                },
              ]
            : undefined
        }
        primaryAction={{
          label: primaryLabel,
          onClick: handlePrimaryAction,
          variant: isUnshareAction ? 'destructive' : 'primary',
          disabled:
            upsertShare.isPending ||
            !shareReadReady ||
            (!isUnshareAction && (passwordMissing || emailsMissing || enableBlockedByPolicy)),
        }}
      >
        {isShareError && (
          <QueryLoadError query={shareQuery} fallback="Couldn't load sharing settings" />
        )}
        <ShareDialogAccess
          value={effectiveMode}
          options={accessModes.map((mode) => ({ value: mode, label: ACCESS_LABELS[mode] }))}
          onValueChange={setDraftMode}
          hint={accessHint}
          disabled={upsertShare.isPending}
        />
        {effectiveMode === 'password' ? (
          <ChipModalField
            type='custom'
            title='Password'
            required={!saved?.hasPassword}
            hint={saved?.hasPassword ? 'Leave blank to keep the current password' : undefined}
          >
            {(aria) => (
              <GeneratedPasswordInput
                {...aria}
                value={draftPassword}
                onChange={setDraftPassword}
                placeholder={saved?.hasPassword ? '••••••••' : undefined}
                disabled={upsertShare.isPending}
              />
            )}
          </ChipModalField>
        ) : null}
        {effectiveMode === 'email' || effectiveMode === 'sso' ? (
          <ChipModalField
            type='emails'
            title='Allowed emails'
            required
            value={effectiveEmails}
            onChange={setDraftEmails}
            validate={validateAllowlistEntry}
            allowDomains
            placeholder='name@company.com or company.com'
            placeholderWithTags='Add email or domain'
            disabled={upsertShare.isPending}
          />
        ) : null}
      </ShareDialog>
      <ChipConfirmModal
        open={open && unshareConfirmOpen}
        onOpenChange={setUnshareConfirmOpen}
        title='Unshare file'
        text='Anyone with the link loses access'
        confirm={{
          label: 'Unshare',
          onClick: unshare,
          pendingLabel: 'Unsharing…',
        }}
      />
    </>
  )
}
