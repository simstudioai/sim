'use client'

import { useEffect, useState } from 'react'
import type { BrowserAgentSignIn } from '@sim/desktop-bridge'
import { ActivityRow, ChipConfirmModal, toast } from '@sim/emcn'
import { getDesktopBridge } from '@/lib/desktop'
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { siteLabel } from '@/app/workspace/[workspaceId]/settings/components/browser/utils'
import { SettingsRowActions } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'

/**
 * The per-site choices beside saved passwords: logins the agent may sign in
 * with, and sites never offered a save. Both only ever shrink from here; the
 * shell's own prompts are the only way to add to them. Removing a never-saved
 * site only undoes that choice, so it takes no confirm.
 */
export function SiteChoices() {
  const [agentSignIns, setAgentSignIns] = useState<BrowserAgentSignIn[]>([])
  const [neverSaved, setNeverSaved] = useState<string[]>([])
  const [pending, setPending] = useState<string | null>(null)
  const [revoking, setRevoking] = useState<BrowserAgentSignIn | null>(null)

  useEffect(() => {
    const credentials = getDesktopBridge()?.browserCredentials
    void credentials?.listAgentSignIns?.().then(setAgentSignIns, () => {})
    void credentials?.listNeverSaved?.().then(setNeverSaved, () => {})
  }, [])

  const update = async (key: string, change: () => Promise<void>) => {
    setPending(key)
    try {
      await change()
    } catch {
      toast.error("Couldn't update this site")
    } finally {
      setPending(null)
    }
  }

  const credentials = getDesktopBridge()?.browserCredentials
  const { revokeAgentSignIn, allowSaving } = credentials ?? {}

  return (
    <>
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
                    actions={[
                      deleteAction(() => setRevoking(grant), {
                        label: 'Revoke',
                        disabled: pending !== null,
                      }),
                    ]}
                  />
                }
              />
            )
          })}
        </SettingsList>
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
                      {
                        label: pending === origin ? 'Removing…' : 'Remove',
                        disabled: pending !== null,
                      }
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
        title='Revoke sign-in'
        text={[
          'Chat asks again before signing in to ',
          { text: revoking ? siteLabel(revoking.origin) : 'this site', bold: true },
        ]}
        confirm={{
          label: 'Revoke',
          pendingLabel: 'Revoking…',
          onClick: () => {
            if (!revoking || !revokeAgentSignIn) return
            return revokeAgentSignIn(revoking.origin, revoking.credentialId).then(setAgentSignIns)
          },
        }}
      />
    </>
  )
}
