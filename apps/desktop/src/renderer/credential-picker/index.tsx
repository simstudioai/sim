import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { Button, Chip, cn, MENU_STYLES, OverflowText } from '@sim/emcn'
import { Key, Settings, X } from '@sim/emcn/icons'
import { createRoot } from 'react-dom/client'
import { initializeShellPage } from '@/renderer/shell'
import type {
  CredentialPickerAccount,
  CredentialPickerApi,
  CredentialPickerConfiguration,
  CredentialPromptResponse,
} from '@/shared/browser-credentials'
import '@/renderer/shell.css'

const api = (window as Window & { simCredentialPicker?: CredentialPickerApi }).simCredentialPicker

const MASKED_PASSWORD = '\u2022'.repeat(8)
/** The shared floating surface without its shadow, which the fitted native window would clip. */
const SURFACE = cn(MENU_STYLES.surface, 'w-full shadow-none')
const ROW = cn(
  MENU_STYLES.rowLayout,
  MENU_STYLES.sizes.md.className,
  'w-full cursor-pointer text-left'
)

type FillConfiguration = Extract<CredentialPickerConfiguration, { kind: 'fill' }>
type PromptConfiguration = Exclude<CredentialPickerConfiguration, FillConfiguration>

/**
 * A ref that reports the surface's height so the native window fits it exactly. Stable, so a
 * re-render (each arrow key) neither re-observes nor re-sizes the window.
 */
function useFitWindow(api: CredentialPickerApi) {
  return useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) return
      const resize = () => api.resize(element.offsetHeight)
      const observer = new ResizeObserver(resize)
      observer.observe(element)
      resize()
      return () => observer.disconnect()
    },
    [api]
  )
}

/** The site's own icon when the source browser had one, else a key. */
function SiteIcon({ icon }: { icon?: string }) {
  return (
    <span className='flex size-5 shrink-0 items-center justify-center'>
      {icon?.startsWith('data:image/') ? (
        <img src={icon} alt='' className='size-4 rounded-sm' />
      ) : (
        <Key className='size-4 text-[var(--text-muted)]' />
      )}
    </span>
  )
}

function AccountText({ account }: { account: CredentialPickerAccount }) {
  return (
    <span className='flex min-w-0 flex-1 flex-col'>
      <OverflowText label={account.username || 'No username'} className='text-control' />
      <span className='text-caption text-[var(--text-muted)]'>
        {account.site ?? MASKED_PASSWORD}
      </span>
    </span>
  )
}

interface FillListProps {
  configuration: FillConfiguration
  api: CredentialPickerApi
}

/**
 * The account list under a login field. Focus stays in the page: its Arrow
 * keys move the highlight here and its Enter fills the highlighted row, as in
 * Chrome. A click on a row fills it directly.
 */
function FillList({ configuration, api }: FillListProps) {
  const fitWindow = useFitWindow(api)
  const [highlighted, setHighlighted] = useState<string | null>(configuration.highlighted ?? null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<{ message: string; stale: boolean } | null>(null)
  const exact = configuration.accounts.filter((account) => !account.site)
  const sameSite = configuration.accounts.filter((account) => account.site)
  const ordered = [...exact, ...sameSite]
  // Typing can narrow a highlighted row away; it is then no longer highlighted.
  const active = ordered.some((account) => account.id === highlighted) ? highlighted : null
  // Narrowed away, a row stays unselected even if typing brings it back, as main has dropped it.
  if (highlighted !== null && active === null) setHighlighted(null)
  const latest = useRef({ ordered, highlighted: active })
  latest.current = { ordered, highlighted: active }

  const move = (step: 1 | -1) => {
    const { ordered, highlighted } = latest.current
    if (!ordered.length) return
    const index = ordered.findIndex((account) => account.id === highlighted)
    const next =
      index === -1
        ? step === 1
          ? 0
          : ordered.length - 1
        : (index + step + ordered.length) % ordered.length
    setHighlighted(ordered[next].id)
    api.highlight(ordered[next].id)
  }

  const moveRef = useRef(move)
  moveRef.current = move
  useEffect(() => api.onNavigate((step) => moveRef.current(step)), [api])

  const list = useRef<HTMLDivElement>(null)
  // A row reached with the arrow keys is scrolled into view, like the page's own lists.
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active])

  // Focus reaches this window only when the user asked for it (the toolbar chooser).
  useEffect(() => {
    const focusList = () => list.current?.focus()
    window.addEventListener('focus', focusList)
    return () => window.removeEventListener('focus', focusList)
  }, [])

  const select = async (id: string) => {
    setPending(true)
    setError(null)
    try {
      const result = await api.select(id)
      if (result === 'filled') api.dismiss()
      else if (result === 'stale-target')
        setError({ message: 'The form changed. Select the field again.', stale: true })
      else setError({ message: "Couldn't fill this form. Try another account.", stale: false })
    } catch {
      setError({ message: "Couldn't fill this form. Try another account.", stale: false })
    } finally {
      setPending(false)
    }
  }

  // The window takes keys only when opened from the toolbar or clicked into.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      move(event.key === 'ArrowDown' ? 1 : -1)
    } else if (event.key === 'Enter' && active) {
      event.preventDefault()
      void select(active)
    } else if (event.key === 'Escape') {
      api.dismiss()
    }
  }

  const disabled = pending || error?.stale === true
  const row = (account: CredentialPickerAccount) => (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events -- an option of the listbox, whose onKeyDown owns keyboard selection
    <div
      key={account.id}
      role='option'
      aria-selected={account.id === active}
      aria-disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        if (!disabled) void select(account.id)
      }}
      className={cn(
        ROW,
        'transition-colors',
        account.id === active
          ? 'bg-[var(--surface-active)]'
          : 'hover-hover:bg-[var(--surface-hover)]',
        disabled && 'cursor-default opacity-60'
      )}
    >
      <SiteIcon icon={account.icon} />
      <OverflowText label={account.username || 'No username'} className='flex-1 text-control' />
      <span className='shrink-0 text-caption text-[var(--text-muted)]'>
        {account.site ?? MASKED_PASSWORD}
      </span>
    </div>
  )

  return (
    <div ref={fitWindow} className={cn(SURFACE, 'p-1')}>
      <div
        ref={list}
        role='listbox'
        aria-label='Saved passwords'
        tabIndex={-1}
        onKeyDown={onKeyDown}
        onFocus={() => {
          if (active === null) move(1)
        }}
        className='max-h-70 overflow-y-auto outline-hidden'
      >
        {exact.map(row)}
        {sameSite.length > 0 && (
          <>
            {exact.length > 0 && <div className={MENU_STYLES.separator} />}
            <div className='px-2 pt-1 pb-0.5 text-caption text-[var(--text-muted)]'>
              Other logins for {configuration.domain}
            </div>
            {sameSite.map(row)}
          </>
        )}
      </div>
      {error && (
        <p role='alert' className='px-2 py-1 text-caption text-[var(--text-error)]'>
          {error.message}
        </p>
      )}
      {configuration.canManage && (
        <>
          <div className={MENU_STYLES.separator} />
          <button
            type='button'
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => api.manage()}
            className={cn(ROW, 'transition-colors hover-hover:bg-[var(--surface-hover)]')}
          >
            <span className='flex size-5 shrink-0 items-center justify-center'>
              <Settings className='size-3.5 text-[var(--text-icon)]' />
            </span>
            <span className='text-control'>Manage passwords</span>
          </button>
        </>
      )}
    </div>
  )
}

interface PromptBubbleProps {
  configuration: PromptConfiguration
  api: CredentialPickerApi
}

/**
 * A small bubble in the panel's top-right corner, like Chrome's. It is shown
 * without focus and no button is focused, so a stray Enter never answers it.
 */
function PromptBubble({ configuration, api }: PromptBubbleProps) {
  const fitWindow = useFitWindow(api)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(false)
  // An insecure site is named with its scheme, so http://bank.example is never read as the real one.
  const url = new URL(configuration.origin)
  const host = url.protocol === 'http:' ? configuration.origin : url.host

  const respond = async (response: CredentialPromptResponse) => {
    setPending(true)
    setError(false)
    try {
      if (await api.respond(response)) api.dismiss()
      else setError(true)
    } catch {
      setError(true)
    } finally {
      setPending(false)
    }
  }

  let title: string
  let account: CredentialPickerAccount
  let actions: ReactNode
  if (configuration.kind === 'save') {
    title = configuration.update ? 'Update password' : 'Save password'
    account = { id: 'typed', username: configuration.username }
    actions = (
      <>
        {!configuration.update && (
          <Chip disabled={pending} onClick={() => void respond({ action: 'never' })}>
            Never
          </Chip>
        )}
        <Chip variant='primary' disabled={pending} onClick={() => void respond({ action: 'save' })}>
          {configuration.update ? 'Update' : 'Save'}
        </Chip>
      </>
    )
  } else {
    title = `Let Sim sign in to ${host}`
    account = configuration.account
    actions = (
      <>
        <Chip disabled={pending} onClick={() => void respond({ action: 'deny' })}>
          Not now
        </Chip>
        <Chip
          variant='primary'
          disabled={pending}
          onClick={() => void respond({ action: 'allow', id: configuration.account.id })}
        >
          Allow
        </Chip>
      </>
    )
  }

  return (
    <div
      ref={fitWindow}
      role='dialog'
      aria-label={title}
      onKeyDown={(event) => {
        if (event.key === 'Escape') api.dismiss()
      }}
      className={cn(SURFACE, 'flex flex-col gap-3 p-3')}
    >
      <div className='flex items-start gap-2'>
        <div className='flex min-w-0 flex-1 flex-col'>
          <OverflowText label={title} className='text-control font-medium' />
          {configuration.kind === 'save' && (
            <OverflowText label={host} className='text-caption text-[var(--text-muted)]' />
          )}
        </div>
        {configuration.kind === 'save' && (
          <Button variant='quiet' size='icon-sm' aria-label='Close' onClick={() => api.dismiss()}>
            <X className='size-3.5' />
          </Button>
        )}
      </div>
      <div className='flex h-11 items-center gap-2 rounded-lg border border-[var(--border)] px-2'>
        <SiteIcon icon={account.icon} />
        <AccountText account={account} />
      </div>
      {configuration.kind === 'agent-sign-in' && (
        <p className='text-caption text-[var(--text-muted)]'>
          Sim will remember this for all chats. Change it in Settings → Browser → Passwords.
        </p>
      )}
      {error && (
        <p role='alert' className='text-caption text-[var(--text-error)]'>
          Something went wrong. Try again.
        </p>
      )}
      <div className='flex justify-end gap-2'>{actions}</div>
    </div>
  )
}

function CredentialPicker({
  configuration: initial,
  api,
}: {
  configuration: CredentialPickerConfiguration
  api: CredentialPickerApi
}) {
  const [configuration, setConfiguration] = useState(initial)
  useEffect(() => api.onConfiguration(setConfiguration), [api])
  return configuration.kind === 'fill' ? (
    <FillList configuration={configuration} api={api} />
  ) : (
    <PromptBubble configuration={configuration} api={api} />
  )
}

const container = document.getElementById('root')
if (!container || !api) throw new Error('Credential picker unavailable')
initializeShellPage()
void api.configuration().then((configuration) => {
  createRoot(container).render(<CredentialPicker configuration={configuration} api={api} />)
})
