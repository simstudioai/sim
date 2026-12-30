import { useEffect, useState } from 'react'
import { Chip, ChipModalBody, ChipModalHeader, ChipModalSurface, Label, Switch } from '@sim/emcn'
import { MEET_ORIGINS, MEET_SPEAKERS_KEY, PAGE_ACCESS_ORIGINS } from '@/config'

interface PageAccessButtonProps {
  allowed?: boolean
  onAccessGranted: () => void
}

export function PageAccessButton({ allowed, onAccessGranted }: PageAccessButtonProps) {
  const [status, setStatus] = useState<'idle' | 'requesting' | 'error'>('idle')

  async function enable() {
    if (status === 'requesting') return
    setStatus('requesting')
    try {
      const granted = await chrome.permissions.request({ origins: PAGE_ACCESS_ORIGINS })
      setStatus('idle')
      if (granted) onAccessGranted()
    } catch {
      setStatus('error')
    }
  }

  if (allowed) {
    return (
      <Chip
        onClick={() =>
          void chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` })
        }
      >
        Manage in browser
      </Chip>
    )
  }

  return (
    <span className='inline-flex flex-wrap items-center gap-2'>
      <Chip disabled={status === 'requesting'} onClick={() => void enable()}>
        Allow across websites
      </Chip>
      {status === 'error' && (
        <span role='status' className='text-caption text-[var(--text-error)]'>
          Couldn't enable page access. Try again.
        </span>
      )}
    </span>
  )
}

/** On while the person has turned it on and Chrome still grants access to Meet. */
function MeetSpeakersSwitch() {
  const [on, setOn] = useState<boolean>()
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let revision = 0
    const update = () => {
      const current = ++revision
      void Promise.all([
        chrome.storage.local.get(MEET_SPEAKERS_KEY),
        chrome.permissions.contains({ origins: MEET_ORIGINS }),
      ]).then(
        ([stored, allowed]) => {
          if (current === revision) setOn(stored[MEET_SPEAKERS_KEY] === true && allowed)
        },
        () => {
          if (current === revision) setOn(false)
        }
      )
    }
    const storageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string
    ) => {
      if (area === 'local' && MEET_SPEAKERS_KEY in changes) update()
    }
    update()
    chrome.storage.onChanged.addListener(storageChanged)
    chrome.permissions.onAdded.addListener(update)
    chrome.permissions.onRemoved.addListener(update)
    return () => {
      revision++
      chrome.storage.onChanged.removeListener(storageChanged)
      chrome.permissions.onAdded.removeListener(update)
      chrome.permissions.onRemoved.removeListener(update)
    }
  }, [])

  async function change(next: boolean) {
    setFailed(false)
    // Chrome asks only from the click itself, so the request comes before anything is awaited.
    if (next && !(await chrome.permissions.request({ origins: MEET_ORIGINS }))) return
    await chrome.storage.local.set({ [MEET_SPEAKERS_KEY]: next })
  }

  return (
    <div className='flex flex-col gap-1'>
      <div className='flex items-center justify-between gap-3'>
        <Label htmlFor='meet-speakers'>Name Meet speakers in Sim meeting notes</Label>
        <Switch
          id='meet-speakers'
          checked={on === true}
          disabled={on === undefined}
          onCheckedChange={(next) => void change(next).catch(() => setFailed(true))}
        />
      </div>
      {failed && (
        <span role='status' className='text-caption text-[var(--text-error)]'>
          Couldn't change this setting. Try again.
        </span>
      )}
    </div>
  )
}

interface SiteAccessDialogProps {
  onClose: () => void
  onAccessGranted: () => void
}

/** Native modality avoids the inline scroll-lock stylesheet blocked by the extension CSP. */
function mountAccessDialog(dialog: HTMLDialogElement | null) {
  if (!dialog) return
  dialog.showModal()
  return () => dialog.close()
}

export function SiteAccessDialog({ onClose, onAccessGranted }: SiteAccessDialogProps) {
  const [allowed, setAllowed] = useState<boolean>()

  useEffect(() => {
    let revision = 0
    const update = () => {
      const current = ++revision
      void chrome.permissions.contains({ origins: PAGE_ACCESS_ORIGINS }).then(
        (next) => {
          if (current === revision) setAllowed(next)
        },
        () => {
          if (current === revision) setAllowed(false)
        }
      )
    }
    update()
    chrome.permissions.onAdded.addListener(update)
    chrome.permissions.onRemoved.addListener(update)
    return () => {
      revision++
      chrome.permissions.onAdded.removeListener(update)
      chrome.permissions.onRemoved.removeListener(update)
    }
  }, [])

  return (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events -- a backdrop click on the native dialog; Escape closes it through onCancel
    <dialog
      ref={mountAccessDialog}
      aria-labelledby='page-access-title'
      className='m-auto max-h-[85vh] w-[90vw] max-w-[440px] overflow-visible border-0 bg-transparent p-0 text-inherit backdrop:bg-[var(--scrim)]'
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <ChipModalSurface>
        <ChipModalHeader onClose={onClose}>
          <span id='page-access-title'>Page access</span>
        </ChipModalHeader>
        <ChipModalBody>
          <p className='text-control text-[var(--text-muted)]'>
            {allowed
              ? 'Allowed across websites.'
              : 'Sim reads pages only when you attach them or send with Reference current page on.'}
          </p>
          <PageAccessButton allowed={allowed} onAccessGranted={onAccessGranted} />
          <MeetSpeakersSwitch />
        </ChipModalBody>
      </ChipModalSurface>
    </dialog>
  )
}
