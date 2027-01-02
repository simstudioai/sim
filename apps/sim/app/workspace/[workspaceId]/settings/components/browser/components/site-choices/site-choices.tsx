'use client'

import { useState } from 'react'
import type { BrowserAgentSignIn } from '@sim/desktop-bridge'
import { ActivityRow, BUSY_DISABLED_REASON, ChipConfirmModal } from '@sim/emcn'
import { QueryLoadError } from '@/components/resource-states'
import { SettingsList } from '@/components/settings/settings-list'
import { SettingsRowActions } from '@/components/settings/settings-row-actions'
import { toastError } from '@/lib/api/client/error-toast'
import { getDesktopBridge } from '@/lib/desktop'
import { deleteAction, disabledBy } from '@/app/workspace/[workspaceId]/components/row-actions'
import { siteLabel } from '@/app/workspace/[workspaceId]/settings/components/browser/utils'
import {
  useBrowserAgentSignIns,
  useBrowserCredentialWriters,
  useBrowserNeverSaved,
} from '@/hooks/queries/desktop-browser-credentials'

/**
 * The per-site choices beside saved passwords: logins the agent may sign in
 * with, and sites never offered a save. Both only ever shrink from here; the
 * shell's own prompts are the only way to add to them. Removing a never-saved
 * site only undoes that choice, so it takes no confirm.
 */
export function SiteChoices() {
  const agentSignInsQuery = useBrowserAgentSignIns()
  const neverSavedQuery = useBrowserNeverSaved()
  const { setAgentSignIns, setNeverSaved } = useBrowserCredentialWriters()
  const [pending, setPending] = useState<string | null>(null)
  const [revoking, setRevoking] = useState<BrowserAgentSignIn | null>(null)

  const agentSignIns = agentSignInsQuery.data ?? []
  const neverSaved = neverSavedQuery.data ?? []
  const busy = disabledBy(pending === null ? undefined : BUSY_DISABLED_REASON)

  const update = async (key: string, change: () => Promise<void>) => {
    setPending(key)
    try {
      await change()
    } catch (error) {
      toastError("Couldn't update site", error)
    } finally {
      setPending(null)
    }
  }

  const credentials = getDesktopBridge()?.browserCredentials
  const { revokeAgentSignIn, allowSaving } = credentials ?? {}

  return (
    <>
      {agentSignInsQuery.error && (
        <QueryLoadError
          query={agentSignInsQuery}
          fallback="Couldn't load sites Chat can sign in to"
        />
      )}
      {agentSignIns.length > 0 && revokeAgentSignIn && (
        <SettingsList title='Sites Chat can sign in to'>
          {agentSignIns.map((grant) => {
            const key = `${grant.origin}\u0000${grant.credentialId}`
            return (
              <ActivityRow
                key={key}
                readOnly
                title={siteLabel(grant.origin)}
                detail={grant.username || 'No username'}
                actions={
                  <SettingsRowActions
                    subject={`sign-in to ${siteLabel(grant.origin)}`}
                    actions={[deleteAction(() => setRevoking(grant), { label: 'Revoke', ...busy })]}
                  />
                }
              />
            )
          })}
        </SettingsList>
      )}
      {neverSavedQuery.error && (
        <QueryLoadError query={neverSavedQuery} fallback="Couldn't load never-saved sites" />
      )}
      {neverSaved.length > 0 && allowSaving && (
        <SettingsList title='Never saved'>
          {neverSaved.map((origin) => (
            <ActivityRow
              key={origin}
              readOnly
              title={siteLabel(origin)}
              actions={
                <SettingsRowActions
                  subject={siteLabel(origin)}
                  actions={[
                    deleteAction(
                      () =>
                        void update(origin, async () => setNeverSaved(await allowSaving(origin))),
                      { label: 'Remove', ...busy }
                    ),
                  ]}
                />
              }
            />
          ))}
        </SettingsList>
      )}
      <ChipConfirmModal
        open={revoking !== null}
        onOpenChange={(open) => {
          if (!open) setRevoking(null)
        }}
        title={`Revoke ${revoking ? siteLabel(revoking.origin) : 'sign-in'}`}
        text='Chat asks again before signing in to it'
        confirm={{
          label: 'Revoke',
          pendingLabel: 'Revoking…',
          onClick: () => {
            if (!revoking || !revokeAgentSignIn) return
            return revokeAgentSignIn(revoking.origin, revoking.credentialId)
              .then(setAgentSignIns)
              .catch(() => {
                throw new Error("Couldn't revoke sign-in")
              })
          },
        }}
      />
    </>
  )
}
