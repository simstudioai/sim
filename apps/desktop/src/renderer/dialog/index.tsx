import { useState } from 'react'
import { DialogFooter, DialogHeader } from '@sim/emcn/dialog/parts'
import { createRoot } from 'react-dom/client'
import { initializeShellPage, mountShellSurface, shellWindow } from '@/renderer/shell'
import type { ShellDialogConfiguration, ShellWindowApi } from '@/shared/shell'
import '@/renderer/shell.css'

interface ShellDialogProps {
  host: ShellWindowApi
  configuration: ShellDialogConfiguration
}

/**
 * A native message box on EMCN's dialog parts: Cancel and the confirm action at the end (a solid
 * destructive confirm when asked), one other choice at the start. Focus starts on the configured
 * default; a long message scrolls while the title and actions stay in view.
 */
function ShellDialog({ host, configuration }: ShellDialogProps) {
  const { title, text, buttons, defaultId, cancelId, primaryVariant, staysOpen } = configuration
  const [pressed, setPressed] = useState(false)
  const primaryId = buttons.length === 1 ? cancelId : buttons.findIndex((_, i) => i !== cancelId)
  const others = buttons.flatMap((_, i) => (i !== primaryId && i !== cancelId ? [i] : []))
  if (others.length > 1) throw new Error('A shell dialog has at most three buttons')
  const startId = others[0]
  const cancel = () => host.respond(cancelId)

  return (
    <form
      ref={(element) =>
        mountShellSurface(element, {
          resize: (height) => host.resizeContent(height),
          dismiss: cancel,
          initialFocus: (surface) =>
            Array.from(surface.querySelectorAll('button')).find(
              (button) => button.textContent === buttons[defaultId]
            ),
        })
      }
      role='dialog'
      aria-modal='true'
      aria-labelledby='dialog-title'
      aria-describedby={text ? 'dialog-message' : undefined}
      tabIndex={-1}
      data-material='floating'
      className='flex max-h-screen flex-col gap-3 p-4'
      onSubmit={(event) => {
        event.preventDefault()
        host.respond(primaryId)
      }}
    >
      <div data-window-drag=''>
        <DialogHeader title={title} titleId='dialog-title' onClose={cancel} />
      </div>
      {text ? (
        <p
          id='dialog-message'
          data-shell-scroll=''
          className='overflow-y-auto whitespace-pre-wrap break-words'
        >
          {text}
        </p>
      ) : null}
      <DialogFooter
        cancelLabel={buttons[cancelId]}
        onPrevious={cancel}
        confirmLabel={primaryId === cancelId ? undefined : buttons[primaryId]}
        destructive={primaryVariant === 'destructive'}
        footerStartAction={
          startId === undefined
            ? undefined
            : startId === staysOpen?.button
              ? {
                  label: pressed ? staysOpen.pressedLabel : buttons[startId],
                  onClick: () => {
                    setPressed(true)
                    host.respond(startId)
                  },
                }
              : { label: buttons[startId], onClick: () => host.respond(startId) }
        }
      />
    </form>
  )
}

const container = document.getElementById('root')
if (!container || !shellWindow) throw new Error('Dialog host is unavailable')
const host = shellWindow
void Promise.all([initializeShellPage(), host.getDialogConfiguration()]).then(
  ([, configuration]) => {
    document.title = configuration.title
    createRoot(container).render(<ShellDialog host={host} configuration={configuration} />)
  }
)
