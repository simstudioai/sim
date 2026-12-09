'use client'

import { createContext, type ReactNode, useContext, useEffect, useState } from 'react'
import { Button } from '@sim/emcn/button'
import { useFeedbackExpiry } from '@sim/emcn/feedback/use-feedback-expiry'
import { Icon } from '@sim/emcn/icon'
import { useScrollEdges } from '@sim/emcn/scroll-area/use-scroll-edges'
import { FailureNotificationsProvider } from '@sim/emcn/status'
import { generateId } from '@sim/utils/id'
import { QueryClientContext } from '@tanstack/react-query'
import { connectToastSink } from '@/lib/toast/sink'
import { createFailureSink } from '@/app/(product)/_components/notification-tray/failure-notices'
import styles from '@/app/(product)/_components/notification-tray/notification-tray.module.css'
import { useTrayLift } from '@/app/(product)/_components/notification-tray/tray-clearance'
import type { ShellNotice } from '@/app/(product)/_lib/data/models/shell'

type Notice = Omit<ShellNotice, 'href'> & {
  /** An `error` notice sets its mark in the destructive ink, as a failed read or action reads. */
  variant?: 'success' | 'error'
  onAction?: () => void
  /**
   * Runs when the reader closes the notice or takes its action, as the legacy toaster does, so a
   * notice that stands for a pending request cancels it rather than leaving it waiting unseen.
   */
  onUserDismiss?: () => void
}

/** What a view raises. The icon follows from the variant unless the notice names its own. */
type NoticeInput = Omit<Notice, 'icon'> & { icon?: Notice['icon'] }

/** Where a view's notices go: this shell's tray. */
export interface PlatformNotices {
  notify: (notice: NoticeInput) => void
  dismiss: (id: string) => void
}
type TrayDisplay = 'hidden' | 'latest' | 'expanded' | 'minimized'

function useNoticeState() {
  const [tray, setTray] = useState(() => ({
    edits: new Map<string, Notice | null>(),
    display: 'hidden' as TrayDisplay,
  }))
  function notify(input: NoticeInput) {
    const notice: Notice = {
      ...input,
      icon: input.icon ?? (input.variant === 'error' ? 'I047' : 'I106'),
    }
    setTray(({ edits, display }) => {
      const next = new Map(edits)
      next.delete(notice.id)
      return {
        edits: next.set(notice.id, notice),
        display: display === 'hidden' ? 'latest' : 'minimized',
      }
    })
  }
  function dismiss(id: string) {
    setTray(({ edits, display }) => {
      const next = new Map(edits).set(id, null)
      // An emptied tray rests, so the next notice pops rather than only counting.
      const rests = display === 'latest' || ![...next.values()].some(Boolean)
      return { edits: next, display: rests ? 'hidden' : display }
    })
  }
  function setDisplay(display: TrayDisplay) {
    setTray((previous) => ({ ...previous, display }))
  }
  return { edits: tray.edits, display: tray.display, setDisplay, notify, dismiss }
}

const Notices = createContext<ReturnType<typeof useNoticeState> | null>(null)

export function usePlatformNotices(): PlatformNotices {
  const notices = useContext(Notices)
  if (!notices) throw new Error('Notifications need a product shell')
  return notices
}

function useTrayState() {
  const state = useContext(Notices)
  if (!state) throw new Error('The notification tray needs a product shell')
  return state
}

/** The session's notices, and the failed reads every FailureNotice in it raises as notices. */
export function NotificationSession({ children }: { children: ReactNode }) {
  const state = useNoticeState()
  const client = useContext(QueryClientContext)
  // notify and dismiss only write state, so the first render's pair stays correct.
  const [failures] = useState(() => createFailureSink(state, client))
  return (
    <Notices.Provider value={state}>
      <FailureNotificationsProvider sink={failures}>{children}</FailureNotificationsProvider>
    </Notices.Provider>
  )
}

/** Delivers the toasts existing query hooks raise, as action-free notices unless they carry one. */
function useToastNotices() {
  const { notify, dismiss } = useTrayState()
  useEffect(
    () =>
      connectToastSink({
        show({ message, description, variant, action, noticeId, onUserDismiss }) {
          const id = noticeId ?? generateId()
          notify({
            id,
            title: message,
            description,
            variant: variant === 'error' ? 'error' : undefined,
            icon: variant === 'warning' ? 'I047' : undefined,
            action: action?.label,
            onAction: action?.onClick,
            onUserDismiss,
          })
          return id
        },
        dismiss,
      }),
    // notify and dismiss only write state, so the first render's pair stays correct.
    []
  )
}

interface NotificationTrayProps {
  history: readonly ShellNotice[]
  navigate: (href: string) => void
}
export function NotificationTray({ history, navigate }: NotificationTrayProps) {
  useToastNotices()
  const stack = useTrayLift()
  const scrollEdges = useScrollEdges<HTMLDivElement>()
  const { edits, display, setDisplay, dismiss } = useTrayState()
  const items = [
    ...history.filter((item) => !edits.has(item.id)),
    ...[...edits.values()].filter((item) => item !== null),
  ]
  const latest = items.at(-1)
  const [engaged, setEngaged] = useState<typeof latest>(undefined)
  useFeedbackExpiry(display === 'latest' && engaged !== latest ? latest : null, () =>
    setDisplay('minimized')
  )
  const shown = display === 'expanded' ? items : display === 'latest' && latest ? [latest] : []
  if (display === 'hidden' || !items.length) return null
  return (
    <section
      ref={stack}
      onPointerEnter={() => setEngaged(latest)}
      onPointerLeave={(event) =>
        setEngaged(event.currentTarget.matches(':focus-within') ? latest : undefined)
      }
      onFocus={() => setEngaged(latest)}
      onBlur={(event) =>
        setEngaged(
          event.currentTarget.contains(event.relatedTarget) || event.currentTarget.matches(':hover')
            ? latest
            : undefined
        )
      }
      aria-label='Notification stack'
      className={styles.stack}
      aria-live='polite'
    >
      {display !== 'latest' && (
        <Button
          variant='outline'
          iconLeft='I106'
          onClick={() => setDisplay(display === 'expanded' ? 'minimized' : 'expanded')}
        >
          {`${items.length === 1 ? 'Notification' : 'Notifications'} ${items.length}`}
        </Button>
      )}
      {shown.length > 0 && (
        <div className={styles.surface}>
          <div ref={scrollEdges} className={styles.notices}>
            {shown.map((item) => (
              <article
                key={item.id}
                aria-label={item.title}
                className={styles.notice}
                data-elevation='menu'
                data-intent={'variant' in item && item.variant === 'error' ? 'danger' : undefined}
              >
                {display === 'latest' && items.length > 1 ? (
                  <span className={styles.markControl}>
                    <Button
                      label='View all notifications'
                      iconLeft={item.icon}
                      onClick={() => setDisplay('expanded')}
                    />
                  </span>
                ) : (
                  <span className={styles.mark}>
                    <Icon name={item.icon} />
                  </span>
                )}
                <div className={styles.copy}>
                  <p className={styles.title}>{item.title}</p>
                  {item.description && <p className={styles.description}>{item.description}</p>}
                </div>
                <div className={styles.actions}>
                  {item.action && (
                    <Button
                      variant='outline'
                      size='sm'
                      onClick={() => {
                        dismiss(item.id)
                        if ('onAction' in item) item.onAction?.()
                        else if ('href' in item && item.href) navigate(item.href)
                        if ('onUserDismiss' in item) item.onUserDismiss?.()
                      }}
                    >
                      {item.action}
                    </Button>
                  )}
                  <Button
                    size='sm'
                    label={`Dismiss ${item.title}`}
                    iconLeft='I105'
                    onClick={() => {
                      dismiss(item.id)
                      if ('onUserDismiss' in item) item.onUserDismiss?.()
                    }}
                  />
                </div>
              </article>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}
