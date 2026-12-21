'use client'

import { useEffect, useState } from 'react'
import type { BrowserAgentSignIn } from '@sim/desktop-bridge'
import { Chip, toast } from '@sim/emcn'
import { getDesktopBridge } from '@/lib/desktop'
import { siteLabel } from '@/app/workspace/[workspaceId]/settings/components/browser/utils'
import {
  RESOURCE_LIST_STACK,
  SettingsResourceRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'

/**
 * The per-site choices beside saved passwords: logins the agent may sign in
 * with, and sites never offered a save. Both only ever shrink from here; the
 * shell's own prompts are the only way to add to them.
 */
export function SiteChoices() {
  const [agentSignIns, setAgentSignIns] = useState<BrowserAgentSignIn[]>([])
  const [neverSaved, setNeverSaved] = useState<string[]>([])
  const [pending, setPending] = useState<string | null>(null)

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
        <SettingsSection label='Sites the agent can sign in to'>
          <div className={RESOURCE_LIST_STACK}>
            {agentSignIns.map((grant) => {
              const key = `${grant.origin}\u0000${grant.credentialId}`
              return (
                <SettingsResourceRow
                  key={key}
                  title={siteLabel(grant.origin)}
                  description={grant.username || 'No username'}
                  trailing={
                    <Chip
                      disabled={pending !== null}
                      onClick={() =>
                        void update(key, async () =>
                          setAgentSignIns(await revokeAgentSignIn(grant.origin, grant.credentialId))
                        )
                      }
                    >
                      {pending === key ? 'Revoking...' : 'Revoke'}
                    </Chip>
                  }
                />
              )
            })}
          </div>
        </SettingsSection>
      )}
      {neverSaved.length > 0 && allowSaving && (
        <SettingsSection label='Never saved'>
          <div className={RESOURCE_LIST_STACK}>
            {neverSaved.map((origin) => (
              <SettingsResourceRow
                key={origin}
                title={siteLabel(origin)}
                trailing={
                  <Chip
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
          </div>
        </SettingsSection>
      )}
    </>
  )
}
