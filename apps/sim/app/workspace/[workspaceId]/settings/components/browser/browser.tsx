'use client'

import { useCallback, useEffect, useState } from 'react'
import { BROWSER_DATA_KINDS, type BrowserDataKind } from '@sim/browser-protocol'
import type { BrowserCredentialMetadata } from '@sim/desktop-bridge'
import { Chip, ChipConfirmModal, OverflowText, Switch, toast } from '@sim/emcn'
import { FolderOpen, Trash } from '@sim/emcn/icons'
import { useQueryState } from 'nuqs'
import { QueryLoadError } from '@/components/resource-states'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { useSettingsSubview } from '@/components/settings/use-settings-subview'
import { getDesktopBridge } from '@/lib/desktop'
import {
  browserPasswordParam,
  browserViewParam,
} from '@/app/workspace/[workspaceId]/settings/[section]/search-params'
import { PasswordsView } from '@/app/workspace/[workspaceId]/settings/components/browser/components/passwords-view/passwords-view'
import {
  useDesktopPreferences,
  useSetDesktopPreferences,
} from '@/hooks/queries/desktop-preferences'
import { useDesktopPreferenceMutation } from '@/hooks/use-desktop-preference-mutation'

interface DataRow {
  kind: BrowserDataKind
  label: string
  description: string
  /** The confirmation's title and button; the row's own button reads `Delete`. */
  action: string
  /**
   * What the user actually loses. Not shown in the row, but spelled out in the
   * confirmation, where it matters.
   */
  consequence: string
}

const PASSWORDS_VIEW = 'passwords'

/**
 * Download history is deliberately absent: files are saved directly to the
 * configured folder without retaining a separate browsing-history record.
 */
const DATA_ROWS: DataRow[] = [
  {
    kind: 'cookies',
    label: 'Cookies',
    description: 'Sign the browser out of every site',
    action: 'Delete cookies',
    consequence: 'signs the browser out of every site it is currently signed into',
  },
  {
    kind: 'site-data',
    label: 'Site data',
    description: 'Erase drafts and preferences sites store',
    action: 'Delete site data',
    consequence: 'erases the data sites have stored locally, such as drafts and preferences',
  },
  {
    kind: 'cache',
    label: 'Cached images and files',
    description: 'Free up space; sites load slower at first',
    action: 'Delete cached images and files',
    consequence: 'frees up space and makes sites load more slowly the first time',
  },
]

export function Browser() {
  const desktopPreferences = useDesktopPreferences()
  const preferences = desktopPreferences.data
  const setPreferences = useSetDesktopPreferences()
  const [credentials, setCredentials] = useState<BrowserCredentialMetadata[]>([])
  /** The desktop app deep-links `?browserView=passwords` and `?browserImport=1`; keep both keys. */
  const passwordsSubview = useSettingsSubview({ idParam: browserViewParam.key })
  const [importParam, setImportParam] = useQueryState('browserImport')
  const [passwordParam, setPasswordParam] = useQueryState(browserPasswordParam.key)
  const openImport = importParam === '1'
  const showPasswords =
    passwordsSubview.id === PASSWORDS_VIEW || openImport || passwordParam !== null
  /** `?browserClear=1` (from the Clear browsing data command) opens Clear all; closing drops it. */
  const [clearParam, setClearParam] = useQueryState('browserClear')
  const [confirmingRow, setConfirmingRow] = useState<DataRow | 'all' | null>(null)
  const confirming = confirmingRow ?? (clearParam === '1' ? 'all' : null)
  const setConfirming = (next: DataRow | 'all' | null) => {
    setConfirmingRow(next)
    if (next === null) void setClearParam(null, { history: 'replace' })
  }
  const [clearPending, setClearPending] = useState(false)

  // A cancelled chooser resolves without preferences, which the hook skips.
  const { pending: downloadDirectoryPending, mutate: chooseDownloadDirectory } =
    useDesktopPreferenceMutation(
      (bridge) => bridge.settings.chooseBrowserDownloadDirectory(),
      "Couldn't update the browser download location",
      setPreferences
    )

  const refreshCredentials = useCallback(async () => {
    const bridge = getDesktopBridge()?.browserCredentials
    if (!bridge) return
    const available = await bridge.isAvailable().catch(() => false)
    setCredentials(available ? await bridge.list().catch(() => []) : [])
  }, [])

  useEffect(() => {
    void refreshCredentials()
  }, [refreshCredentials])

  const { pending: togglePending, mutate: setEnabled } = useDesktopPreferenceMutation(
    (bridge, enabled: boolean) => bridge.settings.setPreference('browserEnabled', enabled),
    "Couldn't update browser settings",
    setPreferences
  )

  const { pending: searchSuggestionsPending, mutate: setSearchSuggestionsEnabled } =
    useDesktopPreferenceMutation(
      async (bridge, enabled: boolean) =>
        bridge.settings.setBrowserSearchSuggestionsEnabled?.(enabled),
      "Couldn't update browser search suggestions",
      setPreferences
    )

  const clear = async (kinds: readonly BrowserDataKind[]) => {
    const desktop = getDesktopBridge()
    if (!desktop) return
    setClearPending(true)
    try {
      await desktop.browserAgent.clearBrowsingData(kinds)
      setConfirming(null)
    } catch {
      toast.error("Couldn't delete browsing data")
    } finally {
      setClearPending(false)
    }
  }

  if (!preferences) {
    return (
      <SettingsPanel>
        {desktopPreferences.error && (
          <QueryLoadError query={desktopPreferences} fallback="Couldn't load browser settings" />
        )}
      </SettingsPanel>
    )
  }

  if (showPasswords) {
    return (
      <PasswordsView
        credentials={credentials}
        initialImportOpen={openImport}
        onChange={setCredentials}
        onBack={() => {
          if (importParam === null && passwordParam === null) {
            passwordsSubview.close()
            return
          }
          // A deep link's import, or a stale password the list fell back from, leaves with it.
          passwordsSubview.close({ history: 'replace' })
          void setImportParam(null)
          void setPasswordParam(null)
        }}
        onImported={refreshCredentials}
      />
    )
  }

  const enabled = preferences.browserEnabled
  const supportsSearchSuggestions = Boolean(
    getDesktopBridge()?.settings.setBrowserSearchSuggestionsEnabled
  )
  const target = confirming === 'all' ? null : confirming

  return (
    <>
      <SettingsPanel>
        <SettingsSection label='Browsing'>
          <SettingsRow
            htmlFor='browser-enabled'
            label='Web browsing'
            description='Let Chat browse the web'
          >
            <Switch
              id='browser-enabled'
              checked={enabled}
              disabled={togglePending}
              onCheckedChange={(checked) => void setEnabled(checked)}
            />
          </SettingsRow>

          {supportsSearchSuggestions && (
            <SettingsRow
              htmlFor='browser-search-suggestions'
              label='Search suggestions'
              description='Send address-bar typing to Google for live completions'
            >
              <Switch
                id='browser-search-suggestions'
                checked={preferences.browserSearchSuggestionsEnabled ?? true}
                disabled={searchSuggestionsPending}
                onCheckedChange={(checked) => void setSearchSuggestionsEnabled(checked)}
              />
            </SettingsRow>
          )}

          <SettingsRow
            label='Download location'
            description={
              <OverflowText label={preferences.browserDownloadDirectory} className='block' />
            }
          >
            <Chip
              variant='border-shadow'
              leftIcon={FolderOpen}
              disabled={downloadDirectoryPending}
              onClick={() => void chooseDownloadDirectory()}
            >
              {downloadDirectoryPending ? 'Choosing…' : 'Change'}
            </Chip>
          </SettingsRow>

          <SettingsRow label='Saved passwords'>
            <Chip variant='border-shadow' onClick={() => passwordsSubview.open(PASSWORDS_VIEW)}>
              Manage
            </Chip>
          </SettingsRow>
        </SettingsSection>

        <SettingsSection
          label='Browsing data'
          actions={
            <Chip
              destructiveHover
              leftIcon={Trash}
              disabled={clearPending}
              onClick={() => setConfirming('all')}
            >
              Clear all
            </Chip>
          }
        >
          {DATA_ROWS.map((row) => (
            <SettingsRow key={row.kind} label={row.label} description={row.description}>
              <Chip
                variant='border-shadow'
                destructiveHover
                leftIcon={Trash}
                disabled={clearPending}
                onClick={() => setConfirming(row)}
                aria-label={`Delete ${row.label}`}
              >
                Delete
              </Chip>
            </SettingsRow>
          ))}
        </SettingsSection>
      </SettingsPanel>

      <ChipConfirmModal
        open={confirming !== null}
        onOpenChange={(open) => !open && setConfirming(null)}
        title={target ? target.action : 'Clear all browsing data'}
        defaultAction={target?.kind === 'cache' ? 'confirm' : 'dismiss'}
        text={[
          'This ',
          {
            text: target
              ? target.consequence
              : 'signs the browser out of every site and erases its cookies, site data, and cache',
            bold: true,
          },
          '. Your Sim account and saved passwords are not affected',
        ]}
        confirm={{
          label: target ? target.action : 'Clear all',
          pending: clearPending,
          pendingLabel: 'Deleting…',
          onClick: () => void clear(target ? [target.kind] : BROWSER_DATA_KINDS),
        }}
      />
    </>
  )
}
