'use client'

import { useEffect, useState } from 'react'
import type { BrowserAgentSignIn } from '@sim/desktop-bridge'
import { ActivityRow, Chip, ChipConfirmModal, toast } from '@sim/emcn'
import { DESTRUCTIVE_HOVER_CLASS } from '@/components/settings/settings-header'
import { getDesktopBridge } from '@/lib/desktop'
import { siteLabel } from '@/app/workspace/[workspaceId]/settings/components/browser/utils'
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
      toast.error('Could not update this site')
    } finally {
      setPending(null)
    }
  }

  const credentials = getDesktopBridge()?.browserCredentials
  const { revokeAgentSignIn, allowSaving } = credentials ?? {}

  return (
    <>
      {agentSignIns.length > 0 && revokeAgentSignIn && (
        <SettingsList title='Sites the agent can sign in to' empty='No sites yet'>
          {agentSignIns.map((grant) => {
            const key = `${grant.origin}\u0000${grant.credentialId}`
            return (
              <ActivityRow
                key={key}
                readOnly
                density='comfortable'
                title={siteLabel(grant.origin)}
                detail={grant.username || 'No username'}
                actions={
                  <Chip
                    className={DESTRUCTIVE_HOVER_CLASS}
                    aria-label={`Revoke sign-in to ${siteLabel(grant.origin)}`}
                    disabled={pending !== null}
                    onClick={() => setRevoking(grant)}
                  >
                    {pending === key ? 'Revoking...' : 'Revoke'}
                  </Chip>
                }
              />
            )
          })}
        </SettingsList>
      )}
      {neverSaved.length > 0 && allowSaving && (
        <SettingsList title='Never saved' empty='No sites yet'>
          {neverSaved.map((origin) => (
            <ActivityRow
              key={origin}
              readOnly
              density='comfortable'
              title={siteLabel(origin)}
              actions={
                <Chip
                  aria-label={`Remove ${siteLabel(origin)}`}
                  disabled={pending !== null}
                  onClick={() =>
                    void update(origin, async () => setNeverSaved(await allowSaving(origin)))
                  }
                >
                  {pending === origin ? 'Removing...' : 'Remove'}
                </Chip>
              }
            />
          ))}
        </SettingsList>
      )}
      <ChipConfirmModal
        open={revoking !== null}
        onOpenChange={(open) => {
          if (!open && pending === null) setRevoking(null)
        }}
        srTitle='Revoke sign-in'
        title='Revoke sign-in'
        text={[
          'Revoke the agent’s sign-in to ',
          { text: revoking ? siteLabel(revoking.origin) : 'this site', bold: true },
          '? It asks again before signing in there.',
        ]}
        confirm={{
          label: 'Revoke',
          pending: pending !== null,
          pendingLabel: 'Revoking...',
          onClick: () => {
            if (!revoking || !revokeAgentSignIn) return
            const grant = revoking
            void update(`${grant.origin}\u0000${grant.credentialId}`, async () =>
              setAgentSignIns(await revokeAgentSignIn(grant.origin, grant.credentialId))
            ).then(() => setRevoking(null))
          },
        }}
      />
    </>
  )
}
