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
 * shell's own prompts are the only way to add to them.
 */
export function SiteChoices() {
  const [agentSignIns, setAgentSignIns] = useState<BrowserAgentSignIn[]>([])
  const [neverSaved, setNeverSaved] = useState<string[]>([])
  const [pending, setPending] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<
    { kind: 'revoke'; grant: BrowserAgentSignIn } | { kind: 'remove'; origin: string } | null
  >(null)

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
                    disabled={pending !== null}
                    onClick={() => setConfirming({ kind: 'revoke', grant })}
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
                  className={DESTRUCTIVE_HOVER_CLASS}
                  disabled={pending !== null}
                  onClick={() => setConfirming({ kind: 'remove', origin })}
                >
                  {pending === origin ? 'Removing...' : 'Remove'}
                </Chip>
              }
            />
          ))}
        </SettingsList>
      )}
      <ChipConfirmModal
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open && pending === null) setConfirming(null)
        }}
        srTitle={confirming?.kind === 'remove' ? 'Remove site' : 'Revoke sign-in'}
        title={confirming?.kind === 'remove' ? 'Remove site' : 'Revoke sign-in'}
        text={
          confirming?.kind === 'remove'
            ? [
                'Remove ',
                { text: siteLabel(confirming.origin), bold: true },
                '? The browser offers to save passwords there again.',
              ]
            : [
                'Revoke the agent’s sign-in to ',
                { text: confirming ? siteLabel(confirming.grant.origin) : 'this site', bold: true },
                '? It asks again before signing in there.',
              ]
        }
        confirm={{
          label: confirming?.kind === 'remove' ? 'Remove' : 'Revoke',
          pending: pending !== null,
          pendingLabel: confirming?.kind === 'remove' ? 'Removing...' : 'Revoking...',
          onClick: () => {
            if (!confirming) return
            if (confirming.kind === 'remove') {
              if (!allowSaving) return
              const { origin } = confirming
              void update(origin, async () => setNeverSaved(await allowSaving(origin))).then(() =>
                setConfirming(null)
              )
              return
            }
            if (!revokeAgentSignIn) return
            const { grant } = confirming
            void update(`${grant.origin}\u0000${grant.credentialId}`, async () =>
              setAgentSignIns(await revokeAgentSignIn(grant.origin, grant.credentialId))
            ).then(() => setConfirming(null))
          },
        }}
      />
    </>
  )
}
