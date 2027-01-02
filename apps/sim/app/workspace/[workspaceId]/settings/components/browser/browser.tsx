'use client'

import { useState } from 'react'
import { BROWSER_DATA_KINDS, type BrowserDataKind } from '@sim/browser-protocol'
import { Chip, ChipConfirmModal, OverflowText, Spinner, Switch } from '@sim/emcn'
import { Trash } from '@sim/emcn/icons'
import { useQueryState } from 'nuqs'
import { QueryLoadError } from '@/components/resource-states'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { useSettingsSubview } from '@/components/settings/use-settings-subview'
import { countLabel } from '@/lib/core/utils/count-label'
import { getDesktopBridge } from '@/lib/desktop'
import {
  browserImportParam,
  browserPasswordParam,
  browserViewParam,
} from '@/app/workspace/[workspaceId]/settings/[section]/search-params'
import { PasswordsView } from '@/app/workspace/[workspaceId]/settings/components/browser/components/passwords-view/passwords-view'
import { useRequireDesktopBridge } from '@/app/workspace/[workspaceId]/settings/hooks/use-require-desktop-bridge'
import {
  useBrowserCredentials,
  useBrowserCredentialWriters,
} from '@/hooks/queries/desktop-browser-credentials'
import {
  useDesktopPreferences,
  useSetDesktopPreferences,
} from '@/hooks/queries/desktop-preferences'
import { useDesktopPreferenceMutation } from '@/hooks/use-desktop-preference-mutation'

interface DataRow {
  kind: BrowserDataKind
  label: string
  description: string
  /** The confirmation's title and the row button's accessible name; the button reads `Delete`. */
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
    description: 'Signs you out of every site',
    action: 'Delete cookies',
    consequence: 'signs the browser out of every site it is currently signed into',
  },
  {
    kind: 'site-data',
    label: 'Site data',
    description: 'Removes drafts and preferences that sites save',
    action: 'Delete site data',
    consequence: 'erases the data sites have stored locally, such as drafts and preferences',
  },
  {
    kind: 'cache',
    label: 'Cached images and files',
    description: 'Frees up space, but sites load slower at first',
    action: 'Delete cached images and files',
    consequence: 'frees up space and makes sites load more slowly the first time',
  },
]

export function Browser() {
  useRequireDesktopBridge()
  const desktopPreferences = useDesktopPreferences()
  const preferences = desktopPreferences.data
  const setPreferences = useSetDesktopPreferences()
  const credentialsQuery = useBrowserCredentials()
  const { setCredentials, refetchAll: refetchCredentials } = useBrowserCredentialWriters()
  /** The desktop app deep-links `?browserView=passwords` and `?browserImport=1`; keep both keys. */
  const passwordsSubview = useSettingsSubview({ idParam: browserViewParam.key })
  const [importParam, setImportParam] = useQueryState(browserImportParam.key)
  const [passwordParam, setPasswordParam] = useQueryState(browserPasswordParam.key)
  const openImport = importParam === '1'
  const showPasswords =
    passwordsSubview.id === PASSWORDS_VIEW || openImport || passwordParam !== null
  const [confirming, setConfirming] = useState<DataRow | 'all' | null>(null)

  // A cancelled chooser resolves without preferences, which the hook skips.
  const { pending: downloadDirectoryPending, mutate: chooseDownloadDirectory } =
    useDesktopPreferenceMutation(
      (bridge) => bridge.settings.chooseBrowserDownloadDirectory(),
      "Couldn't update browser download location",
      setPreferences
    )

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

  /** Rejects with a readable message, so the confirmation shows it and stays open. */
  const clear = async (kinds: readonly BrowserDataKind[]) => {
    const desktop = getDesktopBridge()
    if (!desktop) throw new Error('Browsing data can only be deleted in the desktop app')
    try {
      await desktop.browserAgent.clearBrowsingData(kinds)
    } catch {
      throw new Error("Couldn't delete browsing data")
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
        credentials={credentialsQuery.data ?? null}
        loadError={
          credentialsQuery.error && (
            <QueryLoadError query={credentialsQuery} fallback="Couldn't load saved passwords" />
          )
        }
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
        onImported={refetchCredentials}
      />
    )
  }

  const enabled = preferences.browserEnabled
  const supportsSearchSuggestions = Boolean(
    getDesktopBridge()?.settings.setBrowserSearchSuggestionsEnabled
  )
  const target = confirming === 'all' ? null : confirming
  const savedPasswords = credentialsQuery.data?.length
  /**
   * Rows that only shape browsing pause while Chat may not browse. Saved passwords stay
   * manageable: deleting one is always worth doing.
   */
  const offReason = enabled ? undefined : 'Turn on web browsing first'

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
              description='Sends what you type in the address bar to Google'
            >
              <Switch
                id='browser-search-suggestions'
                checked={preferences.browserSearchSuggestionsEnabled ?? true}
                disabled={searchSuggestionsPending || !enabled}
                disabledReason={offReason}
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
              disabled={downloadDirectoryPending || !enabled}
              disabledReason={offReason}
              leftAdornment={downloadDirectoryPending ? <Spinner /> : undefined}
              onClick={() => void chooseDownloadDirectory()}
            >
              Change
            </Chip>
          </SettingsRow>

          <SettingsRow
            label='Saved passwords'
            description={
              savedPasswords === undefined
                ? 'Logins Chat can fill in'
                : countLabel(savedPasswords, 'saved password')
            }
          >
            <Chip variant='border-shadow' onClick={() => passwordsSubview.open(PASSWORDS_VIEW)}>
              Manage
            </Chip>
          </SettingsRow>
        </SettingsSection>

        <SettingsSection
          label='Browsing data'
          actions={
            <Chip destructiveHover leftIcon={Trash} edge='end' onClick={() => setConfirming('all')}>
              Delete all
            </Chip>
          }
        >
          {DATA_ROWS.map((row) => (
            <SettingsRow key={row.kind} label={row.label} description={row.description}>
              <Chip
                variant='border-shadow'
                destructiveHover
                leftIcon={Trash}
                onClick={() => setConfirming(row)}
                aria-label={row.action}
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
        title={target ? target.action : 'Delete all browsing data'}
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
          label: 'Delete',
          pendingLabel: 'Deleting…',
          onClick: () => clear(target ? [target.kind] : BROWSER_DATA_KINDS),
        }}
      />
    </>
  )
}
