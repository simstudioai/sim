import { type KeyboardEvent, useState } from 'react'
import { ActionMenu, MenuItem } from '@sim/emcn/menu/action-menu'
import popup from '@sim/emcn/menu/popup.shared.module.css'
import { InlineNotice } from '@sim/emcn/status'
import { createRoot } from 'react-dom/client'
import { initializeShellPage, mountShellSurface } from '@/renderer/shell'
import type {
  CredentialPickerApi,
  CredentialPickerConfiguration,
} from '@/shared/browser-credentials'
import '@/renderer/shell.css'

const api = (window as Window & { simCredentialPicker?: CredentialPickerApi }).simCredentialPicker
const FILL_FAILED = 'Could not fill this form. Select the field again.'

/** Enter selects the focused account on keydown, as a menu row does, not on the button's keypress. */
function selectOnEnter(event: KeyboardEvent<HTMLElement>) {
  const row = event.target
  if (event.key !== 'Enter' || !(row instanceof HTMLElement) || row.role !== 'menuitem') return
  event.preventDefault()
  row.click()
}

interface CredentialPickerProps {
  configuration: CredentialPickerConfiguration
  api: CredentialPickerApi
}

/** EMCN's menu fills the window: rows for the saved accounts under the site's heading. */
function CredentialPicker({ configuration, api }: CredentialPickerProps) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function select(id: string) {
    setPending(true)
    setError(null)
    try {
      const result = await api.select(id)
      if (result === 'filled') api.dismiss()
      else
        setError(
          result === 'stale-target' ? 'The form changed. Select the field again.' : FILL_FAILED
        )
    } catch {
      setError(FILL_FAILED)
    } finally {
      setPending(false)
    }
  }

  return (
    <div
      ref={(element) =>
        mountShellSurface(element, {
          resize: (height) => api.resize(height),
          dismiss: () => api.dismiss(),
          initialFocus: (surface) =>
            surface.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)'),
        })
      }
      data-window-popup=''
      onKeyDown={selectOnEnter}
    >
      <ActionMenu label='Saved passwords'>
        <div className={popup.heading} role='presentation'>
          {new URL(configuration.origin).host}
        </div>
        <div className={popup.list} data-shell-scroll=''>
          {configuration.accounts.map((account) => (
            <MenuItem
              key={account.id}
              label={account.username || 'No username'}
              disabled={pending || error !== null}
              onSelect={() => void select(account.id)}
            />
          ))}
        </div>
        {error && <InlineNotice intent='danger' message={error} />}
      </ActionMenu>
    </div>
  )
}

const container = document.getElementById('root')
if (!container || !api) throw new Error('Credential picker unavailable')
const picker = api
void Promise.all([initializeShellPage(), picker.configuration()]).then(([, configuration]) => {
  createRoot(container).render(<CredentialPicker configuration={configuration} api={picker} />)
})
