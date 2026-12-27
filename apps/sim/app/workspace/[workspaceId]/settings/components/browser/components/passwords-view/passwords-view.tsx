'use client'

import { useCallback, useMemo, useState } from 'react'
import type { BrowserCredentialMetadata } from '@sim/desktop-bridge'
import { ActivityRow, ChipConfirmModal } from '@sim/emcn'
import { Trash, Upload } from '@sim/emcn/icons'
import { BrowserCredentialIcon } from '@/components/browser-credential-icon'
import { BrowserImportDialog } from '@/components/browser-import/browser-import-dialog'
import { SettingsList } from '@/components/settings/settings-list'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { useSettingsSubview } from '@/components/settings/use-settings-subview'
import { getDesktopBridge } from '@/lib/desktop'
import { browserPasswordParam } from '@/app/workspace/[workspaceId]/settings/[section]/search-params'
import { PasswordDetail } from '@/app/workspace/[workspaceId]/settings/components/browser/components/password-detail/password-detail'
import { SiteChoices } from '@/app/workspace/[workspaceId]/settings/components/browser/components/site-choices/site-choices'
import { siteLabel } from '@/app/workspace/[workspaceId]/settings/components/browser/utils'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'

function pluralize(count: number, noun: string): string {
  return `${count} ${count === 1 ? noun : `${noun}s`}`
}

interface PasswordsViewProps {
  /** `null` until the first list lands: the header shows, the body stays empty. */
  credentials: BrowserCredentialMetadata[] | null
  initialImportOpen?: boolean
  onChange: (credentials: BrowserCredentialMetadata[]) => void
  onBack: () => void
  /** Lets the Browser page refresh its own counts after an import. */
  onImported: () => Promise<unknown>
}

/**
 * The saved-password list, laid out like the integrations page: one card per
 * login, each opening its own detail page. Nothing secret is shown here — the
 * password only exists on the detail page, and only after Touch ID.
 */
export function PasswordsView({
  credentials,
  initialImportOpen = false,
  onChange,
  onBack,
  onImported,
}: PasswordsViewProps) {
  const [searchTerm, setSearchTerm] = useSettingsSearch()
  const subview = useSettingsSubview({ idParam: browserPasswordParam.key })
  const [confirmingDeleteAll, setConfirmingDeleteAll] = useState(false)
  const [importOpen, setImportOpen] = useState(initialImportOpen)

  const forgetAll = useCallback(async () => {
    const bridge = getDesktopBridge()?.browserCredentials
    if (!bridge) return
    try {
      onChange(await bridge.forgetAll())
    } catch {
      throw new Error("Couldn't delete saved passwords")
    }
  }, [onChange])

  const filtered = useMemo(() => {
    if (!credentials) return []
    const needle = searchTerm.trim().toLowerCase()
    if (!needle) return credentials
    return credentials.filter(
      ({ origin, username }) =>
        origin.toLowerCase().includes(needle) || username.toLowerCase().includes(needle)
    )
  }, [credentials, searchTerm])

  const selected = credentials?.find(({ id }) => id === subview.id) ?? null
  if (selected) {
    return <PasswordDetail credential={selected} onBack={subview.close} onForgotten={onChange} />
  }

  const canImport = Boolean(getDesktopBridge()?.browserImport?.importFromChrome)
  const count = credentials?.length ?? 0

  return (
    <>
      <SettingsPanel
        back={{ onSelect: onBack }}
        title='Passwords'
        search={{ value: searchTerm, onChange: setSearchTerm, placeholder: 'Search passwords…' }}
        actions={[
          ...(count > 0
            ? [
                {
                  label: 'Delete all',
                  icon: Trash,
                  destructive: true,
                  onSelect: () => setConfirmingDeleteAll(true),
                },
              ]
            : []),
          ...(canImport
            ? [
                {
                  label: 'Import',
                  icon: Upload,
                  variant: 'primary' as const,
                  onSelect: () => setImportOpen(true),
                },
              ]
            : []),
        ]}
      >
        {credentials && (
          <>
            <SettingsList empty={count > 0 ? 'No matching passwords' : 'No saved passwords yet'}>
              {filtered.map((credential) => (
                <ActivityRow
                  key={credential.id}
                  leading={<BrowserCredentialIcon icon={credential.icon} />}
                  title={siteLabel(credential.origin)}
                  detail={credential.username || 'No username'}
                  onOpen={() => subview.open(credential.id)}
                />
              ))}
            </SettingsList>
            {/* Deleting a password drops its agent sign-in too, so the list reloads with them. */}
            <SiteChoices key={count} />
          </>
        )}
      </SettingsPanel>

      <BrowserImportDialog open={importOpen} onOpenChange={setImportOpen} onImported={onImported} />

      <ChipConfirmModal
        open={confirmingDeleteAll}
        onOpenChange={(open) => !open && setConfirmingDeleteAll(false)}
        title='Delete all passwords'
        text={[
          'This permanently deletes ',
          { text: `all ${pluralize(count, 'saved password')}`, bold: true },
          ' from this device, along with the sites Chat can sign in to and the sites never saved. Your accounts on those sites are not affected',
        ]}
        confirm={{
          label: 'Delete all',
          pendingLabel: 'Deleting…',
          onClick: forgetAll,
        }}
      />
    </>
  )
}
