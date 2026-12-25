'use client'

import { useRef, useState } from 'react'
import type {
  BrowserChromeImportResult,
  BrowserImportError,
  BrowserImportProfile,
} from '@sim/desktop-bridge'
import { toast } from '@sim/emcn'
import { ImportModal } from '@/components/browser-import/import-modal'
import { getDesktopBridge } from '@/lib/desktop'
import { useBrowserImportProfiles } from '@/hooks/queries/browser-import'

const IMPORT_ERROR_MESSAGES: Record<BrowserImportError, string> = {
  'unsupported-platform': 'Importing from another browser is only supported on macOS.',
  'chrome-not-found': "Couldn't find that browser profile.",
  'keychain-unavailable':
    "Sim needs your permission to read that browser's saved data. Allow the Keychain prompt and try again.",
  'keychain-item-missing': 'Open that browser once, then import again.',
  'profile-unreadable':
    "Couldn't read that browser's data. Try quitting the other browser, then import again.",
  'unsupported-schema': "Sim can't read that browser's data format yet.",
  'nothing-imported': 'Nothing from that profile could be imported.',
  'vault-unavailable':
    'This device cannot store passwords securely, so saved passwords were not imported.',
  unknown: "Couldn't import from that browser.",
}

/** A newer desktop shell can report an error this page does not know yet; it reads as unknown. */
export function importErrorMessage(error: BrowserImportError): string {
  return Object.hasOwn(IMPORT_ERROR_MESSAGES, error)
    ? IMPORT_ERROR_MESSAGES[error]
    : IMPORT_ERROR_MESSAGES.unknown
}

/** Counts only what landed; importing a cookie does not guarantee a signed-in session. */
function importSummary({ cookies, passwords }: BrowserChromeImportResult): string | null {
  const parts: string[] = []
  const saved = passwords.passwordsAdded + passwords.passwordsUpdated
  if (cookies.cookiesImported > 0) {
    parts.push(`${cookies.cookiesImported} ${cookies.cookiesImported === 1 ? 'cookie' : 'cookies'}`)
  }
  if (saved > 0) parts.push(`${saved} ${saved === 1 ? 'password' : 'passwords'}`)
  return parts.length > 0 ? `Imported ${parts.join(' and ')}` : null
}

interface BrowserImportDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onImported: () => Promise<unknown>
}

/** Shares the same user-initiated import flow between Settings and the browser panel. */
export function BrowserImportDialog({ open, onOpenChange, onImported }: BrowserImportDialogProps) {
  const available = Boolean(getDesktopBridge()?.browserImport?.listChromeProfiles)
  const profilesQuery = useBrowserImportProfiles(open && available)
  const [pending, setPending] = useState(false)
  const importInFlight = useRef(false)
  const error = !available
    ? 'Browser import is not available on this device'
    : profilesQuery.isError
      ? "Couldn't load browser profiles"
      : undefined

  async function importFromBrowser(profile: BrowserImportProfile) {
    const runImport = getDesktopBridge()?.browserImport?.importFromChrome
    if (!runImport || importInFlight.current) return
    importInFlight.current = true
    setPending(true)
    try {
      /** The IPC call must precede any await to preserve the click's user activation. */
      const result = await runImport(profile.id, 'replace')
      const summary = importSummary(result)
      const failures: string[] = []
      if (result.cookies.error) {
        failures.push(`Cookies: ${importErrorMessage(result.cookies.error)}`)
      }
      if (result.passwords.error) {
        failures.push(`Passwords: ${importErrorMessage(result.passwords.error)}`)
      }
      if (failures.length > 0) {
        const description = failures.join('. ')
        if (summary) toast.warning(`${summary} from ${profile.label}`, { description })
        else toast.error(`Couldn't import from ${profile.label}`, { description })
      } else {
        if (summary) toast.success(`${summary} from ${profile.label}`)
        else toast.info(`Nothing new to import from ${profile.label}`)
        onOpenChange(false)
      }
      await onImported().catch(() => {
        toast.error("Couldn't refresh the browser", {
          description: 'The import finished. Try reopening the browser',
        })
      })
    } catch {
      toast.error("Couldn't import from that browser")
    } finally {
      importInFlight.current = false
      setPending(false)
    }
  }

  return (
    <ImportModal
      open={open}
      onOpenChange={onOpenChange}
      profiles={profilesQuery.data ?? []}
      loading={available && profilesQuery.isPending}
      error={error}
      pending={pending}
      onImport={(profile) => void importFromBrowser(profile)}
    />
  )
}
